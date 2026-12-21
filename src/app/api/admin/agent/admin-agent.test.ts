// /api/admin/agent in process: real admin guard and session; the agent is a stubbed fetch.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { loadConfig } from '@/server/config';
import { saveTokens } from '@/server/auth/tokenStore';
import { createSessionCookie } from '@/server/auth/session';
import { GET, PUT } from './route';

const URL_ = 'https://app.example/api/admin/agent';
let dir: string;
let admin: string;
let plain: string;
const saved = { ...process.env };
const SETTINGS = { version: 1, instructions: 'hi', rules: [{ name: 'a', text: 'b' }], blockedFields: ['Account.Foo'] };
const tok = (userId: string, username: string) => ({
  userId, instanceUrl: 'https://example.my.salesforce.com', accessToken: 'at', refreshToken: 'rt', displayName: 'U', issuedAt: Date.now(), username,
});
function req(method: string, body?: unknown, cookie: string | null = admin) {
  const headers: Record<string, string> = {};
  if (cookie !== null) headers.cookie = `cb_session=${cookie}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return new NextRequest(URL_, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
const jsonRes = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-admin-agent-'));
  Object.assign(process.env, {
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://app.example/api/auth/callback', DATA_DIR: dir,
    SESSION_SECRET: 's'.repeat(40), TOKEN_ENC_KEY: crypto.randomBytes(32).toString('base64'),
    ADMIN_USERS: 'boss@example.com', AGENT_URL: 'http://127.0.0.1:4100', AGENT_SECRET: 'agent-test-secret-0123456789abcdef-xyz',
  });
  const cfg = loadConfig();
  await saveTokens(cfg, tok('005ADMIN', 'boss@example.com'));
  await saveTokens(cfg, tok('005PLAIN', 'user@example.com'));
  admin = createSessionCookie(cfg, '005ADMIN');
  plain = createSessionCookie(cfg, '005PLAIN');
});
afterEach(() => { process.env = { ...saved }; vi.unstubAllGlobals(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('/api/admin/agent', () => {
  it('signed out gives 401, a non-admin gets 403 and the agent is never called', async () => {
    const f = vi.fn(() => jsonRes(SETTINGS));
    vi.stubGlobal('fetch', f);
    expect((await GET(req('GET', undefined, null))).status).toBe(401);
    expect((await GET(req('GET', undefined, plain))).status).toBe(403);
    expect((await PUT(req('PUT', { settings: SETTINGS }, plain))).status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });

  it('an unconfigured agent gives 503 AGENT_UNAVAILABLE on GET and PUT', async () => {
    delete process.env.AGENT_URL; delete process.env.AGENT_SECRET;
    const f = vi.fn(); vi.stubGlobal('fetch', f);
    for (const res of [await GET(req('GET')), await PUT(req('PUT', { settings: SETTINGS }))]) {
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ code: 'AGENT_UNAVAILABLE' });
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('an unreachable agent gives 503', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('ECONNREFUSED'))));
    expect((await GET(req('GET'))).status).toBe(503);
  });

  it('GET proxies the settings with the bearer secret', async () => {
    const f = vi.fn((_u: string, _i?: RequestInit) => jsonRes(SETTINGS));
    vi.stubGlobal('fetch', f);
    const res = await GET(req('GET'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SETTINGS);
    expect(f.mock.calls[0][0]).toBe('http://127.0.0.1:4100/v1/settings');
    expect((f.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer agent-test-secret-0123456789abcdef-xyz');
  });

  it('PUT forwards actorUserId from the session, not the body', async () => {
    const f = vi.fn((_u: string, _i?: RequestInit) => jsonRes(SETTINGS));
    vi.stubGlobal('fetch', f);
    const res = await PUT(req('PUT', { settings: SETTINGS, actorUserId: '005EVIL' }));
    expect(res.status).toBe(400); // strict body: an extra key is refused
    expect(f).not.toHaveBeenCalled();
    expect((await PUT(req('PUT', { settings: SETTINGS }))).status).toBe(200);
    expect(JSON.parse(String(f.mock.calls[0][1]?.body))).toEqual({ actorUserId: '005ADMIN', settings: SETTINGS });
    expect(f.mock.calls[0][1]?.method).toBe('PUT');
  });

  it('passes through a 400 message and SETTINGS_CORRUPT; other agent errors become 503', async () => {
    vi.stubGlobal('fetch', vi.fn(() => jsonRes({ code: 'INVALID_INPUT', message: 'rules: too many' }, 400)));
    const bad = await PUT(req('PUT', { settings: SETTINGS }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ code: 'INVALID_INPUT', message: 'rules: too many' });
    vi.stubGlobal('fetch', vi.fn(() => jsonRes({ code: 'SETTINGS_CORRUPT' }, 500)));
    const corrupt = await GET(req('GET'));
    expect(corrupt.status).toBe(500);
    expect(await corrupt.json()).toEqual({ code: 'SETTINGS_CORRUPT' });
    vi.stubGlobal('fetch', vi.fn(() => jsonRes({ code: 'X' }, 401)));
    expect((await GET(req('GET'))).status).toBe(503);
  });
});
