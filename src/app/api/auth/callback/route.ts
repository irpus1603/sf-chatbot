import { NextResponse, type NextRequest } from 'next/server';
import { loadConfig } from '@/server/config';
import { exchangeCode } from '@/server/auth/oauth';
import { saveTokens } from '@/server/auth/tokenStore';
import { SESSION_COOKIE, SESSION_TTL_MS, createSessionCookie } from '@/server/auth/session';
import { PKCE_COOKIE, STATE_COOKIE, baseCookie, localeOf, appUrl } from '@/server/auth/cookies';
import { recordSignIn } from '@/server/auth/users';
import { AppError } from '@/server/types';
import { log } from '@/server/log';

export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  const locale = localeOf(req);
  const params = req.nextUrl.searchParams;
  const verifier = req.cookies.get(PKCE_COOKIE)?.value;
  const expectedState = req.cookies.get(STATE_COOKIE)?.value;
  const code = params.get('code');

  const finish = (res: NextResponse) => {
    res.cookies.delete({ name: PKCE_COOKIE, path: '/api/auth' });
    res.cookies.delete({ name: STATE_COOKIE, path: '/api/auth' });
    return res;
  };

  if (params.get('error')) {
    return finish(NextResponse.redirect(appUrl(cfg.sfCallbackUrl, `/${locale}/login?error=denied`)));
  }
  if (!code || !verifier || !expectedState || params.get('state') !== expectedState) {
    return finish(NextResponse.json({ error: 'invalid_state' }, { status: 400 }));
  }

  try {
    const tokens = await exchangeCode(cfg, code, verifier);
    await saveTokens(cfg, tokens);
    await recordSignIn(cfg, tokens).catch(() => log.info({ event: 'users_record_failed' }));
    const res = NextResponse.redirect(appUrl(cfg.sfCallbackUrl, `/${locale}`));
    res.cookies.set(SESSION_COOKIE, createSessionCookie(cfg, tokens.userId), {
      ...baseCookie, path: '/', maxAge: SESSION_TTL_MS / 1000,
    });
    return finish(res);
  } catch (e) {
    const reason = e instanceof AppError ? e.code : 'ERROR';
    log.info({ event: 'auth_callback_failed', code: reason }); // code only: no token, code or user data
    return finish(NextResponse.redirect(appUrl(cfg.sfCallbackUrl, `/${locale}/login?error=${reason}`)));
  }
}
