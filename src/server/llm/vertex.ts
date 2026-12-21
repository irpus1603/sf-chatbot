import { createPrivateKey, createSign } from 'node:crypto';

export type ServiceAccount = { project_id: string; client_email: string; private_key: string; private_key_id: string };

export const REGION_RE = /^(global|[a-z]+-[a-z]+\d+)$/;
const PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const MAX_SA_CHARS = 10_000;
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const TOKEN_TIMEOUT_MS = 10_000;
const REFRESH_MARGIN_MS = 5 * 60_000;

/** Parse a service-account JSON. Errors name the bad field only, never a value. */
export function parseServiceAccount(raw: string): ServiceAccount {
  if (raw.length > MAX_SA_CHARS) throw new Error('SA_INVALID:size');
  let j: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, '').trim());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    j = parsed as Record<string, unknown>;
  } catch {
    throw new Error('SA_INVALID:json');
  }
  if (j.type !== 'service_account') throw new Error('SA_INVALID:type');
  for (const f of ['project_id', 'client_email', 'private_key', 'private_key_id'] as const) {
    if (typeof j[f] !== 'string' || !j[f]) throw new Error(`SA_INVALID:${f}`);
  }
  if (!PROJECT_RE.test(j.project_id as string)) throw new Error('SA_INVALID:project_id');
  try { createPrivateKey(j.private_key as string); } catch { throw new Error('SA_INVALID:private_key'); }
  return { project_id: j.project_id as string, client_email: j.client_email as string, private_key: j.private_key as string, private_key_id: j.private_key_id as string };
}

export function vertexBaseUrl(project: string, region: string): string {
  if (!REGION_RE.test(region)) throw new Error('SA_INVALID:region');
  if (!PROJECT_RE.test(project)) throw new Error('SA_INVALID:project_id');
  const host = region === 'global' ? 'aiplatform.googleapis.com' : `${region}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${project}/locations/${region}/endpoints/openapi`;
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

function signJwt(sa: ServiceAccount, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000);
  const data = `${b64({ alg: 'RS256', typ: 'JWT', kid: sa.private_key_id })}.${b64({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 })}`;
  const sig = createSign('RSA-SHA256').update(data).sign(sa.private_key).toString('base64url');
  return `${data}.${sig}`;
}

/** Access-token source: cached per instance, refreshed 5 minutes before expiry, one shared in-flight request. */
export function createTokenSource(sa: ServiceAccount, deps: { fetch?: typeof fetch; now?: () => number } = {}): () => Promise<string> {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  let cached: { token: string; expiresAt: number } | null = null;
  let inflight: Promise<string> | null = null;

  async function refresh(): Promise<string> {
    const t0 = now();
    const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(sa, t0) });
    const res = await doFetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString(), signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS) });
    // A rejected assertion (bad key / disabled account) is a bad credential: surface as 401. Never include the response body.
    if (!res.ok) throw Object.assign(new Error('Vertex token request failed'), { status: res.status === 400 || res.status === 401 ? 401 : res.status });
    const j = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof j.access_token !== 'string' || !j.access_token) throw Object.assign(new Error('Vertex token response invalid'), { status: res.status });
    const ttl = typeof j.expires_in === 'number' ? j.expires_in : 3600;
    cached = { token: j.access_token, expiresAt: t0 + ttl * 1000 };
    return j.access_token;
  }

  return async () => {
    if (cached && cached.expiresAt - now() >= REFRESH_MARGIN_MS) return cached.token;
    inflight ??= refresh().finally(() => { inflight = null; });
    return inflight;
  };
}
