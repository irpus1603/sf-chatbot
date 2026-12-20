import type { NextRequest } from 'next/server';

export const PKCE_COOKIE = 'cb_pkce';
export const STATE_COOKIE = 'cb_state';

export const baseCookie = { httpOnly: true, secure: true, sameSite: 'lax' as const };
export const flowCookie = { ...baseCookie, path: '/api/auth', maxAge: 600 };

export function localeOf(req: NextRequest): 'en' | 'id' {
  const v = req.cookies.get('NEXT_LOCALE')?.value;
  return v === 'id' ? 'id' : 'en';
}

/**
 * The app's public origin, taken from SF_CALLBACK_URL. Behind a reverse proxy, req.url carries
 * the server's own listen address (e.g. localhost:3110), so redirects must not be built from it.
 */
export function appUrl(callbackUrl: string, path: string): URL {
  return new URL(path, new URL(callbackUrl).origin);
}
