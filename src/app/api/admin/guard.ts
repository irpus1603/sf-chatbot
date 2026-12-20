import { NextResponse, type NextRequest } from 'next/server';
import { requireAdmin } from '@/server/auth/admin';
import { SESSION_COOKIE } from '@/server/auth/session';
import type { Config } from '@/server/config';
import type { StoredTokens } from '@/server/auth/tokenStore';
import { AppError } from '@/server/types';

const NO_STORE = { 'cache-control': 'no-store' };
export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/** Origin (if sent) and content-type checks for state-changing calls, then the admin check.
 *  Returns the admin's tokens, or the response to send. */
export async function guard(
  cfg: Config, req: NextRequest, mutating: boolean,
): Promise<{ tokens: StoredTokens } | { res: NextResponse }> {
  if (mutating) {
    const origin = req.headers.get('origin');
    if (origin !== null && origin !== new URL(cfg.sfCallbackUrl).origin) return { res: json({ code: 'FORBIDDEN' }, 403) };
  }
  let r: Awaited<ReturnType<typeof requireAdmin>>;
  try {
    r = await requireAdmin(cfg, req.cookies.get(SESSION_COOKIE)?.value);
  } catch (e) {
    return { res: json({ code: e instanceof AppError ? e.code : 'SF_UNAVAILABLE' }, 502) };
  }
  if ('status' in r) return { res: json({ code: r.status === 401 ? 'SESSION_EXPIRED' : 'FORBIDDEN' }, r.status) };
  if (mutating && !(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    return { res: json({ code: 'UNSUPPORTED_MEDIA_TYPE' }, 415) };
  }
  return { tokens: r.tokens };
}

export async function readJson(req: NextRequest): Promise<unknown> {
  try { return await req.json(); } catch { return undefined; }
}
