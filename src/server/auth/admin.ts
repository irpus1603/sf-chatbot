import type { Config } from '@/server/config';
import { AppError } from '@/server/types';
import { getUserCtx } from '@/server/auth/userContext';
import type { StoredTokens } from '@/server/auth/tokenStore';
import { getStoredRole } from '@/server/auth/users';

/** True when the user's username (case-insensitive) or Salesforce id is in ADMIN_USERS.
 *  Ids are case-sensitive; a listed 15-char id matches the first 15 chars of an 18-char id. */
export function isAdmin(cfg: Config, tokens: Pick<StoredTokens, 'userId' | 'username'>): boolean {
  const username = tokens.username?.trim().toLowerCase();
  return cfg.adminUsers.some((entry) => {
    if (username && entry.toLowerCase() === username) return true;
    if (entry === tokens.userId) return true;
    return entry.length === 15 && tokens.userId.length === 18 && tokens.userId.startsWith(entry);
  });
}

/** ADMIN_USERS match (always superadmin), else the role stored in users.json. */
export async function isSuperadmin(cfg: Config, tokens: Pick<StoredTokens, 'userId' | 'username'>): Promise<boolean> {
  if (isAdmin(cfg, tokens)) return true;
  return (await getStoredRole(cfg, tokens.userId)) === 'superadmin';
}

/** Superadmins and Technical users may ask about Salesforce setup. Technical does not grant Settings. */
export async function canUseSetupTools(cfg: Config, tokens: Pick<StoredTokens, 'userId' | 'username'>): Promise<boolean> {
  if (await isSuperadmin(cfg, tokens)) return true;
  return (await getStoredRole(cfg, tokens.userId)) === 'technical';
}

/** 401 when signed out, 403 when signed in but not a superadmin. Other errors from getUserCtx
 *  (SF_UNAVAILABLE, AUTH_ERROR) are rethrown for the caller to map as it does today. */
export async function requireAdmin(
  cfg: Config, cookieValue: string | undefined, fetchFn: typeof fetch = fetch,
): Promise<{ tokens: StoredTokens } | { status: 401 | 403 }> {
  let tokens: StoredTokens;
  try {
    ({ tokens } = await getUserCtx(cfg, cookieValue, fetchFn));
  } catch (e) {
    if (e instanceof AppError && e.code === 'SESSION_EXPIRED') return { status: 401 };
    throw e;
  }
  return (await isSuperadmin(cfg, tokens)) ? { tokens } : { status: 403 };
}
