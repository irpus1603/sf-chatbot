import { NextResponse, type NextRequest } from 'next/server';
import { loadConfig } from '@/server/config';
import { buildAuthorize } from '@/server/auth/oauth';
import { PKCE_COOKIE, STATE_COOKIE, flowCookie } from '@/server/auth/cookies';

/** The origin the browser used, honouring a reverse proxy's forwarded headers. */
function requestOrigin(req: NextRequest): string {
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? req.nextUrl.host;
  const proto = req.headers.get('x-forwarded-proto') ?? req.nextUrl.protocol.replace(/:$/, '');
  return `${proto}://${host}`;
}

export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  // The PKCE and state cookies are per host, and Salesforce returns to SF_CALLBACK_URL.
  // Start the flow on that same origin, or the callback cannot read the cookies.
  const appOrigin = new URL(cfg.sfCallbackUrl).origin;
  if (requestOrigin(req) !== appOrigin) {
    return NextResponse.redirect(new URL('/api/auth/login', appOrigin));
  }
  const { url, verifier, state } = buildAuthorize(cfg);
  const res = NextResponse.redirect(url);
  res.cookies.set(PKCE_COOKIE, verifier, flowCookie);
  res.cookies.set(STATE_COOKIE, state, flowCookie);
  return res;
}
