// /api/admin/users in process: real routes, admin guard, store and session.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const logInfo = vi.hoisted(() => vi.fn());
vi.mock('@/server/log', () => ({ log: { info: logInfo } }));

import { loadConfig } from '@/server/config';
import { saveTokens } from '@/server/auth/tokenStore';
import { createSessionCookie } from '@/server/auth/session';
import { recordSignIn } from '@/server/auth/users';
import { GET } from './route';
import { PUT } from './[userId]/route';

const URL_ = 'https://app.example/api/admin/users';
let dir: string;
let admin: string;
let plain: string;
const saved = { ...process.env };

const tok = (userId: string, username?: string) => ({
  userId, instanceUrl: 'https://example.my.salesforce.com', accessToken: 'at-secret', refreshToken: 'rt-secret', displayName: 'U', issuedAt: Date.now(),
  ...(username ? { username } : {}),
});
function req(method: string, body?: unknown, o: { cookie?: string | null; origin?: string; id?: string } = {}) {
  const headers: Record<string, string> = {};
  if (o.cookie !== null) headers.cookie = `cb_session=${o.cookie ?? admin}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (o.origin) headers.origin = o.origin;
  return new NextRequest(o.id ? `${URL_}/${o.id}` : URL_, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
const put = (id: string, body: unknown, o: Parameters<typeof req>[2] = {}) =>
  PUT(req('PUT', body, { ...o, id }), { params: Promise.resolve({ userId: id }) });

beforeEach(async () => {
  logInfo.mockClear();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-users-'));
  Object.assign(process.env, {
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://app.example/api/auth/callback', DATA_DIR: dir,
    SESSION_SECRET: 's'.repeat(40), TOKEN_ENC_KEY: crypto.randomBytes(32).toString('base64'),
    ADMIN_USERS: 'boss@example.com',
  });
  const cfg = loadConfig();
  await saveTokens(cfg, tok('005ADMIN', 'boss@example.com'));
  await saveTokens(cfg, tok('005PLAIN', 'user@example.com'));
  await recordSignIn(cfg, { userId: '005ADMIN', username: 'boss@example.com', displayName: 'Boss' }, 1);
  await recordSignIn(cfg, { userId: '005PLAIN', username: 'user@example.com', displayName: 'Plain' }, 2);
  await recordSignIn(cfg, { userId: '005OTHER', username: 'other@example.com', displayName: 'Other' }, 3);
  admin = createSessionCookie(cfg, '005ADMIN');
  plain = createSessionCookie(cfg, '005PLAIN');
});
afterEach(() => { process.env = { ...saved }; fs.rmSync(dir, { recursive: true, force: true }); });

describe('/api/admin/users', () => {
  it('signed out gives 401', async () => {
    expect((await GET(req('GET', undefined, { cookie: null }))).status).toBe(401);
    expect((await put('005PLAIN', { role: 'user' }, { cookie: null })).status).toBe(401);
  });

  it('a non-superadmin gets 403', async () => {
    expect((await GET(req('GET', undefined, { cookie: plain }))).status).toBe(403);
    expect((await put('005OTHER', { role: 'superadmin' }, { cookie: plain })).status).toBe(403);
  });

  it('lists users without token fields', async () => {
    const res = await GET(req('GET'));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).not.toMatch(/secret|accessToken|refreshToken|instanceUrl/);
    const { users } = JSON.parse(text);
    expect(users).toHaveLength(3);
    expect(users.find((u: { userId: string }) => u.userId === '005ADMIN')).toMatchObject({
      username: 'boss@example.com', displayName: 'Boss', role: 'user', effectiveRole: 'superadmin', lockedBySetting: true, lastSeen: 1,
    });
  });

  it('promotes a user and logs hashed ids', async () => {
    const res = await put('005OTHER', { role: 'superadmin' });
    expect(res.status).toBe(200);
    const { users } = await res.json();
    expect(users.find((u: { userId: string }) => u.userId === '005OTHER')).toMatchObject({ role: 'superadmin', effectiveRole: 'superadmin' });
    const entry = logInfo.mock.calls.map((c) => c[0]).find((e) => e.event === 'user_role');
    expect(entry).toMatchObject({ role: 'superadmin' });
    expect(entry.actorHash).toMatch(/^[0-9a-f]{12}$/);
    expect(entry.targetHash).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(entry)).not.toContain('005');
  });

  it('a locked user gives 400 LOCKED', async () => {
    const res = await put('005ADMIN', { role: 'user' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'LOCKED' });
  });

  it('demoting the last superadmin gives 400 LAST_SUPERADMIN', async () => {
    // 005OTHER becomes a stored superadmin; once ADMIN_USERS no longer lists the boss, it is the only one.
    await put('005OTHER', { role: 'superadmin' });
    await saveTokens(loadConfig(), tok('005OTHER', 'other@example.com'));
    const cookie = createSessionCookie(loadConfig(), '005OTHER');
    process.env.ADMIN_USERS = '';
    const res = await put('005OTHER', { role: 'user' }, { cookie });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'LAST_SUPERADMIN' });
  });

  it('an unknown id gives 404', async () => {
    const res = await put('005NOPE', { role: 'user' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: 'NOT_FOUND' });
  });

  it('accepts the technical role', async () => {
    const res = await put('005OTHER', { role: 'technical' });
    expect(res.status).toBe(200);
    const { users } = await res.json();
    expect(users.find((u: { userId: string }) => u.userId === '005OTHER')).toMatchObject({ role: 'technical', effectiveRole: 'technical' });
  });

  it('a bad role or extra field gives 400 BAD_REQUEST', async () => {
    for (const body of [{ role: 'owner' }, {}, { role: 'user', x: 1 }]) {
      const res = await put('005OTHER', body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: 'BAD_REQUEST' });
    }
  });

  it('inherited keys like constructor are rejected and nothing is saved', async () => {
    const file = path.join(dir, 'settings', 'users.json');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    for (const id of ['constructor', '__proto__', 'toString']) expect([400, 404]).toContain((await put(id, { role: 'superadmin' })).status);
    expect(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null).toBe(before);
  });

  it('an unexpected failure gives 500 and logs user_role_failed (event only)', async () => {
    const file = path.join(dir, 'settings', 'users.json');
    fs.chmodSync(file, 0o000);
    try {
      logInfo.mockClear();
      expect((await put('005OTHER', { role: 'superadmin' })).status).toBe(500);
    } finally { fs.chmodSync(file, 0o600); }
    expect(logInfo).toHaveBeenCalledWith({ event: 'user_role_failed' });
  });

  it('a cross-origin PUT gives 403', async () => {
    expect((await put('005OTHER', { role: 'superadmin' }, { origin: 'https://evil.example' })).status).toBe(403);
  });
});
