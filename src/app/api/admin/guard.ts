import { NextResponse, type NextRequest } from 'next/server';
import { requireAdmin } from '@/server/auth/admin';
import { getUserCtx } from '@/server/auth/userContext';
import { SESSION_COOKIE } from '@/server/auth/session';
import type { Config } from '@/server/config';
import type { StoredTokens } from '@/server/auth/tokenStore';
import { AppError } from '@/server/types';

const NO_STORE = { 'cache-control': 'no-store' };
export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/** Same-origin check: an Origin header, when sent, must be the app's own. */
export function originOk(cfg: Config, req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  return origin === null || origin === new URL(cfg.sfCallbackUrl).origin;
}
const isJson = (req: NextRequest) => (req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json');

type Lookup = () => Promise<{ tokens: StoredTokens } | { status: 401 | 403 }>;

/** Shared by guard() and guardUser(): origin check, session lookup (401 when signed out), then content type. */
async function check(cfg: Config, req: NextRequest, mutating: boolean, lookup: Lookup): Promise<{ tokens: StoredTokens } | { res: NextResponse }> {
  if (mutating && !originOk(cfg, req)) return { res: json({ code: 'FORBIDDEN' }, 403) };
  let r: Awaited<ReturnType<Lookup>>;
  try {
    r = await lookup();
  } catch (e) {
    return { res: json({ code: e instanceof AppError ? e.code : 'SF_UNAVAILABLE' }, 502) };
  }
  if ('status' in r) return { res: json({ code: r.status === 401 ? 'SESSION_EXPIRED' : 'FORBIDDEN' }, r.status) };
  if (mutating && !isJson(req)) return { res: json({ code: 'UNSUPPORTED_MEDIA_TYPE' }, 415) };
  return { tokens: r.tokens };
}

/** Origin (if sent) and content-type checks for state-changing calls, then the admin check.
 *  Returns the admin's tokens, or the response to send. */
export function guard(cfg: Config, req: NextRequest, mutating: boolean) {
  return check(cfg, req, mutating, () => requireAdmin(cfg, req.cookies.get(SESSION_COOKIE)?.value));
}

/** Same checks as guard() for any signed-in user (no superadmin check). */
export function guardUser(cfg: Config, req: NextRequest, mutating: boolean) {
  return check(cfg, req, mutating, async () => {
    try {
      return { tokens: (await getUserCtx(cfg, req.cookies.get(SESSION_COOKIE)?.value)).tokens };
    } catch (e) {
      if (e instanceof AppError && e.code === 'SESSION_EXPIRED') return { status: 401 as const };
      throw e;
    }
  });
}

export async function readJson(req: NextRequest): Promise<unknown> {
  try { return await req.json(); } catch { return undefined; }
}
