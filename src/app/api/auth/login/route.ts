import { NextResponse, type NextRequest } from 'next/server';
import { loadConfig } from '@/server/config';
import { buildAuthorize } from '@/server/auth/oauth';
import { PKCE_COOKIE, STATE_COOKIE, flowCookie } from '@/server/auth/cookies';

export async function GET(_req: NextRequest) {
  const { url, verifier, state } = buildAuthorize(loadConfig());
  const res = NextResponse.redirect(url);
  res.cookies.set(PKCE_COOKIE, verifier, flowCookie);
  res.cookies.set(STATE_COOKIE, state, flowCookie);
  return res;
}
