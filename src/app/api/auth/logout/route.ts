import { NextResponse, type NextRequest } from 'next/server';
import { loadConfig } from '@/server/config';
import { deleteTokens } from '@/server/auth/tokenStore';
import { SESSION_COOKIE, readSessionCookie } from '@/server/auth/session';
import { localeOf, appUrl } from '@/server/auth/cookies';

async function logout(req: NextRequest) {
  const cfg = loadConfig();
  const session = readSessionCookie(cfg, req.cookies.get(SESSION_COOKIE)?.value);
  if (session) await deleteTokens(cfg, session.userId);
  const res = NextResponse.redirect(appUrl(cfg.sfCallbackUrl, `/${localeOf(req)}/login`), 303);
  res.cookies.delete({ name: SESSION_COOKIE, path: '/' });
  return res;
}

export { logout as GET, logout as POST };
