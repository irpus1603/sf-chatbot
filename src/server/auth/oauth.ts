import { createHash, randomBytes } from 'node:crypto';
import type { Config } from '@/server/config';
import { AppError } from '@/server/types';
import { log } from '@/server/log';
import type { StoredTokens } from '@/server/auth/tokenStore';

type FetchFn = typeof fetch;

export function buildAuthorize(cfg: Config): { url: string; verifier: string; state: string } {
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(16).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.sfClientId,
    redirect_uri: cfg.sfCallbackUrl,
    scope: 'api refresh_token',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  return { url: `${cfg.sfLoginUrl}/services/oauth2/authorize?${q}`, verifier, state };
}

async function postToken(cfg: Config, form: Record<string, string>, fetchFn: FetchFn): Promise<Record<string, string>> {
  let res: Response;
  try {
    res = await fetchFn(`${cfg.sfLoginUrl}/services/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
    });
  } catch {
    throw new AppError('SF_UNAVAILABLE', 'Salesforce token endpoint unreachable');
  }
  if (!res.ok) {
    if (res.status >= 500) throw new AppError('SF_UNAVAILABLE', `Salesforce token endpoint returned ${res.status}`);
    const err = await res.json().then((b: { error?: unknown }) => b?.error, () => undefined);
    // Only an invalid/expired/revoked grant means "sign in again"; anything else (bad client id,
    // callback URL, app policy) is a configuration problem the user cannot fix by retrying.
    if (err === 'invalid_grant') throw new AppError('SESSION_EXPIRED', 'Salesforce rejected the grant');
    throw new AppError('AUTH_ERROR', `Salesforce token endpoint returned ${res.status}`, { error: typeof err === 'string' ? err : undefined });
  }
  return (await res.json()) as Record<string, string>;
}

/** Best-effort: the username is only used for the ADMIN_USERS check, so a failure is logged
 *  (user id only, never the username) and sign-in continues without it. */
async function lookupUsername(
  cfg: Config, instanceUrl: string, accessToken: string, userId: string, fetchFn: FetchFn,
): Promise<string | undefined> {
  if (!/^[A-Za-z0-9]{15,18}$/.test(userId)) return undefined;
  try {
    const q = encodeURIComponent(`SELECT Username FROM User WHERE Id = '${userId}'`);
    const r = await fetchFn(`${instanceUrl}/services/data/${cfg.sfApiVersion}/query?q=${q}`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    });
    if (r.ok) {
      const u = ((await r.json()) as { records?: Array<{ Username?: unknown }> }).records?.[0]?.Username;
      if (typeof u === 'string' && u) return u;
    }
  } catch {
    // fall through to the log below
  }
  log.info({ event: 'admin_username_lookup_failed', userId });
  return undefined;
}

export async function exchangeCode(
  cfg: Config, code: string, verifier: string, fetchFn: FetchFn = fetch,
): Promise<StoredTokens> {
  const body = await postToken(cfg, {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    client_id: cfg.sfClientId,
    redirect_uri: cfg.sfCallbackUrl,
  }, fetchFn);
  const userId = (body.id ?? '').split('/').filter(Boolean).pop();
  if (!body.access_token || !body.refresh_token || !body.instance_url || !userId) {
    throw new AppError('SF_UNAVAILABLE', 'Unexpected Salesforce token response');
  }
  let displayName = userId;
  try {
    const r = await fetchFn(`${body.instance_url}/services/oauth2/userinfo`, {
      headers: { authorization: `Bearer ${body.access_token}`, accept: 'application/json' },
    });
    if (r.ok) displayName = ((await r.json()) as { name?: string }).name || userId;
  } catch {
    // display name is cosmetic; fall back to the user id
  }
  const username = await lookupUsername(cfg, body.instance_url, body.access_token, userId, fetchFn);
  return {
    userId, instanceUrl: body.instance_url, accessToken: body.access_token,
    refreshToken: body.refresh_token, displayName, issuedAt: Date.now(),
    ...(username ? { username } : {}),
  };
}

export async function refreshTokens(cfg: Config, t: StoredTokens, fetchFn: FetchFn = fetch): Promise<StoredTokens> {
  const body = await postToken(cfg, {
    grant_type: 'refresh_token',
    refresh_token: t.refreshToken,
    client_id: cfg.sfClientId,
  }, fetchFn);
  if (!body.access_token) throw new AppError('SF_UNAVAILABLE', 'Unexpected Salesforce refresh response');
  return {
    ...t,
    accessToken: body.access_token,
    refreshToken: body.refresh_token || t.refreshToken,
    instanceUrl: body.instance_url || t.instanceUrl,
    issuedAt: Date.now(),
  };
}
