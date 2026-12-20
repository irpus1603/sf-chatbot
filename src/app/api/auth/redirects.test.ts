import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as callback } from './callback/route';
import { GET as logout } from './logout/route';

// Behind Caddy, next start sees its own listen address (localhost:3110), not the public domain.
const internal = 'http://localhost:3110';
const saved = { ...process.env };
beforeEach(() => {
  Object.assign(process.env, {
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://chat.example.test/api/auth/callback', DATA_DIR: '/tmp/cb-redirect-test',
    SESSION_SECRET: 's'.repeat(40), TOKEN_ENC_KEY: crypto.randomBytes(32).toString('base64'),
  });
});
afterEach(() => { process.env = { ...saved }; vi.unstubAllGlobals(); });

describe('auth redirects use the public address from SF_CALLBACK_URL', () => {
  it('callback: a denied sign-in returns to the public login page', async () => {
    const res = await callback(new NextRequest(`${internal}/api/auth/callback?error=access_denied`));
    expect(res.headers.get('location')).toBe('https://chat.example.test/en/login?error=denied');
  });

  it('callback: a failed code exchange returns to the public login page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"invalid_grant"}', { status: 400 })));
    const req = new NextRequest(`${internal}/api/auth/callback?code=c&state=s`, {
      headers: { cookie: 'cb_pkce=v; cb_state=s' },
    });
    const res = await callback(req);
    expect(new URL(res.headers.get('location')!).origin).toBe('https://chat.example.test');
  });

  it('logout returns to the public login page', async () => {
    const res = await logout(new NextRequest(`${internal}/api/auth/logout`));
    expect(res.headers.get('location')).toBe('https://chat.example.test/en/login');
  });
});
