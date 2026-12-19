import type { Config } from '@/server/config';
import { AppError, type UserCtx } from '@/server/types';
import { readSessionCookie } from '@/server/auth/session';
import { getTokens, saveTokens, deleteTokens, type StoredTokens } from '@/server/auth/tokenStore';
import { refreshTokens } from '@/server/auth/oauth';

// Salesforce access tokens last at least the org's session timeout (default 2h);
// refresh well before that so tool calls never start with a near-expired token.
const REFRESH_AFTER_MS = 30 * 60 * 1000;

export async function getUserCtx(
  cfg: Config, cookieValue: string | undefined, fetchFn: typeof fetch = fetch,
): Promise<{ ctx: UserCtx; tokens: StoredTokens }> {
  const session = readSessionCookie(cfg, cookieValue);
  if (!session) throw new AppError('SESSION_EXPIRED', 'No valid session');
  let tokens = await getTokens(cfg, session.userId);
  if (!tokens) throw new AppError('SESSION_EXPIRED', 'No stored tokens');
  if (Date.now() - tokens.issuedAt > REFRESH_AFTER_MS) {
    try {
      tokens = await refreshTokens(cfg, tokens, fetchFn);
    } catch (e) {
      if (e instanceof AppError && e.code === 'SESSION_EXPIRED') await deleteTokens(cfg, session.userId);
      throw e;
    }
    await saveTokens(cfg, tokens);
  }
  return {
    ctx: { userId: tokens.userId, instanceUrl: tokens.instanceUrl, accessToken: tokens.accessToken },
    tokens,
  };
}
