import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/server/auth/oauth', () => ({ exchangeCode: vi.fn() }));
vi.mock('@/server/log', () => ({ log: { info: vi.fn() } }));

import { exchangeCode } from '@/server/auth/oauth';
import { log } from '@/server/log';
import { loadConfig } from '@/server/config';
import { saveTokens, getTokens } from '@/server/auth/tokenStore';
import { createSessionCookie } from '@/server/auth/session';
import { listUsers } from '@/server/auth/users';
import { AppError } from '@/server/types';
import { GET as callback } from './callback/route';
import { POST as logout } from './logout/route';

let dir: string;
const saved = { ...process.env };
beforeEach(() => {
  vi.clearAllMocks();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-routes-'));
  Object.assign(process.env, {
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://app.example/api/auth/callback', DATA_DIR: dir,
    SESSION_SECRET: 's'.repeat(40), TOKEN_ENC_KEY: crypto.randomBytes(32).toString('base64'),
    LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'k',
  });
});
afterEach(() => { process.env = { ...saved }; fs.rmSync(dir, { recursive: true, force: true }); });

describe('auth callback', () => {
  it('logs only the error code when the code exchange fails and sends the user to the login page', async () => {
    vi.mocked(exchangeCode).mockRejectedValue(new AppError('AUTH_ERROR', 'Salesforce token endpoint returned 400'));
    const req = new NextRequest('https://app.example/api/auth/callback?code=CODE-SECRET&state=st', {
      headers: { cookie: 'cb_pkce=VERIFIER-SECRET; cb_state=st' },
    });
    const res = await callback(req);
    expect(res.headers.get('location')).toBe('https://app.example/en/login?error=AUTH_ERROR');
    expect(log.info).toHaveBeenCalledWith({ event: 'auth_callback_failed', code: 'AUTH_ERROR' });
    expect(JSON.stringify(vi.mocked(log.info).mock.calls)).not.toMatch(/SECRET/);
  });

  const okTokens = { userId: '005OK', username: 'ok@x.test', instanceUrl: 'https://i', accessToken: 'a', refreshToken: 'r', displayName: 'Ok', issuedAt: Date.now() };
  const okReq = () => new NextRequest('https://app.example/api/auth/callback?code=C&state=st', { headers: { cookie: 'cb_pkce=V; cb_state=st' } });

  it('records the user on a successful sign-in', async () => {
    vi.mocked(exchangeCode).mockResolvedValue(okTokens);
    const res = await callback(okReq());
    expect(res.headers.get('location')).toBe('https://app.example/en');
    expect(await listUsers(loadConfig())).toMatchObject([{ userId: '005OK', role: 'user' }]);
  });

  it('still signs in when recording the user fails', async () => {
    vi.mocked(exchangeCode).mockResolvedValue(okTokens);
    fs.writeFileSync(path.join(dir, 'settings'), 'not a directory');
    const res = await callback(okReq());
    expect(res.headers.get('location')).toBe('https://app.example/en');
    expect(log.info).toHaveBeenCalledWith({ event: 'users_record_failed' });
  });
});

describe('logout', () => {
  it('deletes the stored tokens and the user\'s sf home', async () => {
    const cfg = loadConfig();
    await saveTokens(cfg, { userId: '005X', instanceUrl: 'https://i', accessToken: 'a', refreshToken: 'r', displayName: 'U', issuedAt: Date.now() });
    const home = path.join(dir, 'sfhome', crypto.createHash('sha256').update('005X').digest('hex'));
    fs.mkdirSync(home, { recursive: true });
    const req = new NextRequest('https://app.example/api/auth/logout', {
      method: 'POST', headers: { cookie: `cb_session=${createSessionCookie(cfg, '005X')}` },
    });
    const res = await logout(req);
    expect(res.status).toBe(303);
    expect(await getTokens(cfg, '005X')).toBeNull();
    expect(fs.existsSync(home)).toBe(false);
  });
});
