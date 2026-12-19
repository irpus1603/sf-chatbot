import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as login } from './route';

const saved = { ...process.env };
beforeEach(() => {
  Object.assign(process.env, {
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://192.168.18.16:3000/api/auth/callback', DATA_DIR: '/tmp/cb-login-test',
    SESSION_SECRET: 's'.repeat(40), TOKEN_ENC_KEY: crypto.randomBytes(32).toString('base64'),
    LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'k',
  });
});
afterEach(() => { process.env = { ...saved }; });

describe('login', () => {
  it('sends a visitor on another address to the callback address first, without starting the flow', async () => {
    const res = await login(new NextRequest('https://localhost:3000/api/auth/login'));
    expect(res.headers.get('location')).toBe('https://192.168.18.16:3000/api/auth/login');
    expect(res.cookies.get('cb_pkce')).toBeUndefined();
    expect(res.cookies.get('cb_state')).toBeUndefined();
  });

  it('starts the Salesforce flow on the callback address, with PKCE and state cookies', async () => {
    const res = await login(new NextRequest('https://192.168.18.16:3000/api/auth/login'));
    const loc = new URL(res.headers.get('location')!);
    expect(loc.pathname).toBe('/services/oauth2/authorize');
    expect(loc.searchParams.get('redirect_uri')).toBe('https://192.168.18.16:3000/api/auth/callback');
    expect(res.cookies.get('cb_pkce')?.value).toBeTruthy();
    expect(res.cookies.get('cb_state')?.value).toBeTruthy();
  });

  it('honours the forwarded host and protocol set by a reverse proxy', async () => {
    const req = new NextRequest('http://127.0.0.1:3000/api/auth/login', {
      headers: { 'x-forwarded-host': '192.168.18.16:3000', 'x-forwarded-proto': 'https' },
    });
    const res = await login(req);
    expect(new URL(res.headers.get('location')!).pathname).toBe('/services/oauth2/authorize');
  });
});
