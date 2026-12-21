// /api/admin/llm in process: real routes, admin guard, store and session; only the LLM is fake.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const PEM = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
const PEM_FRAGMENT = PEM.split('\n')[1];
const fake = vi.hoisted(() => ({ complete: (async () => ({ text: null, toolCalls: [] })) as () => Promise<unknown> }));
vi.mock('@/server/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/llm')>()),
  getProvider: () => ({ complete: () => fake.complete() }),
}));
const logInfo = vi.hoisted(() => vi.fn());
vi.mock('@/server/log', () => ({ log: { info: logInfo } }));

import { loadConfig } from '@/server/config';
import { saveTokens } from '@/server/auth/tokenStore';
import { createSessionCookie } from '@/server/auth/session';
import { GET, PUT } from './route';
import { POST } from './test/route';

const URL_ = 'https://app.example/api/admin/llm';
const KEY = 'sk-dummy-test-key-1234';
let dir: string;
let admin: string;
let plain: string;
let stale: string;
const saved = { ...process.env };
const settingsFile = () => path.join(dir, 'settings', 'llm.json');

const tok = (userId: string, username?: string) => ({
  userId, instanceUrl: 'https://example.my.salesforce.com', accessToken: 'at', refreshToken: 'rt', displayName: 'U', issuedAt: Date.now(),
  ...(username ? { username } : {}),
});
function req(method: string, body?: unknown, o: { cookie?: string | null; ct?: string; origin?: string; url?: string } = {}) {
  const headers: Record<string, string> = {};
  if (o.cookie !== null) headers.cookie = `cb_session=${o.cookie ?? admin}`;
  if (body !== undefined) headers['content-type'] = o.ct ?? 'application/json';
  if (o.origin) headers.origin = o.origin;
  return new NextRequest(o.url ?? URL_, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
}
const put = (body: unknown, o?: Parameters<typeof req>[2]) => PUT(req('PUT', body, o));

beforeEach(async () => {
  logInfo.mockClear();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-admin-'));
  Object.assign(process.env, {
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://app.example/api/auth/callback', DATA_DIR: dir,
    SESSION_SECRET: 's'.repeat(40), TOKEN_ENC_KEY: crypto.randomBytes(32).toString('base64'),
    ADMIN_USERS: 'boss@example.com',
  });
  delete process.env.LLM_PROVIDER; delete process.env.LLM_MODEL; delete process.env.LLM_API_KEY; delete process.env.LLM_BASE_URL;
  const cfg = loadConfig();
  await saveTokens(cfg, tok('005ADMIN', 'boss@example.com'));
  await saveTokens(cfg, tok('005PLAIN', 'user@example.com'));
  await saveTokens(cfg, tok('005STALE'));
  admin = createSessionCookie(cfg, '005ADMIN');
  plain = createSessionCookie(cfg, '005PLAIN');
  stale = createSessionCookie(cfg, '005STALE');
});
afterEach(() => { process.env = { ...saved }; fs.rmSync(dir, { recursive: true, force: true }); });

describe('/api/admin/llm access', () => {
  it('signed out gives 401 on GET, PUT and POST', async () => {
    expect((await GET(req('GET', undefined, { cookie: null }))).status).toBe(401);
    expect((await put({ provider: 'openai', model: 'm' }, { cookie: null })).status).toBe(401);
    expect((await POST(req('POST', { provider: 'openai' }, { cookie: null, url: `${URL_}/test` }))).status).toBe(401);
  });

  it('a non-admin, or a stale token without username, gets 403 and the file is untouched', async () => {
    expect((await put({ provider: 'openai', model: 'a', apiKey: KEY, makeActive: true })).status).toBe(200);
    const before = fs.readFileSync(settingsFile());
    for (const c of [plain, stale]) {
      expect((await GET(req('GET', undefined, { cookie: c }))).status).toBe(403);
      expect((await put({ provider: 'openai', model: 'hacked', clearKey: true }, { cookie: c })).status).toBe(403);
      expect((await POST(req('POST', { provider: 'openai' }, { cookie: c, url: `${URL_}/test` }))).status).toBe(403);
    }
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it('refuses a web address in the model field (400)', async () => {
    const res = await put({ provider: 'sahabat', model: 'https://sahabat.signalhub.id/v1' });
    expect(res.status).toBe(400);
  });

  it('responses are no-store', async () => {
    expect((await GET(req('GET'))).headers.get('cache-control')).toBe('no-store');
    expect((await GET(req('GET', undefined, { cookie: null }))).headers.get('cache-control')).toBe('no-store');
  });
});

describe('PUT /api/admin/llm', () => {
  it('round-trips model and keyLast4; GET never contains the key', async () => {
    const res = await put({ provider: 'openai', model: 'gpt-x', apiKey: KEY, makeActive: true });
    expect(res.status).toBe(200);
    const view = await (await GET(req('GET'))).json();
    expect(view.providers.openai).toMatchObject({ model: 'gpt-x', hasKey: true, keyLast4: KEY.slice(-4) });
    expect(view.active).toBe('openai');
    expect(JSON.stringify(view)).not.toContain(KEY);
    expect(JSON.stringify(await res.json())).not.toContain(KEY);
  });

  it('F7: the key is trimmed before it is stored', async () => {
    const res = await put({ provider: 'openai', model: 'a', apiKey: `${KEY} \n` });
    expect(res.status).toBe(200);
    const { getSavedSelection } = await import('@/server/llm/settings');
    expect((await getSavedSelection(loadConfig(), 'openai'))?.apiKey).toBe(KEY);
    expect((await put({ provider: 'openai', model: 'a', apiKey: '        ' })).status).toBe(400);
  });

  it('a model change with no key keeps the existing key', async () => {
    await put({ provider: 'openai', model: 'a', apiKey: KEY });
    const res = await put({ provider: 'openai', model: 'b' });
    expect(res.status).toBe(200);
    expect((await res.json()).providers.openai).toMatchObject({ model: 'b', hasKey: true, keyLast4: KEY.slice(-4) });
  });

  it('logs one llm_settings line per save, without the key or a username', async () => {
    await put({ provider: 'openai', model: 'a', apiKey: KEY, makeActive: true });
    expect(logInfo).toHaveBeenCalledTimes(1);
    const f = logInfo.mock.calls[0][0];
    expect(f).toEqual({ event: 'llm_settings', userId: '005ADMIN', provider: 'openai', model: 'a', changed: ['model', 'key', 'active'] });
    const s = JSON.stringify(logInfo.mock.calls);
    expect(s).not.toContain(KEY);
    expect(s).not.toContain('boss@example.com');
  });

  it('rejects wrong content-type with 415 and a foreign Origin with 403', async () => {
    expect((await put('provider=openai', { ct: 'text/plain' })).status).toBe(415);
    expect((await put({ provider: 'openai', model: 'a' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await put({ provider: 'openai', model: 'a' }, { origin: 'https://app.example' })).status).toBe(200);
    expect(fs.existsSync(settingsFile())).toBe(true);
  });

  it('validates the body', async () => {
    const bad = [
      { provider: 'openai', model: 'a', baseUrl: 'https://x.example' },
      { provider: 'custom', model: 'a', baseUrl: 'ftp://x.example' },
      { provider: 'custom', model: 'a', baseUrl: 'not a url' },
      { provider: 'openai', model: 'a\nb' },
      { provider: 'openai', model: 'x'.repeat(201) },
      { provider: 'openai', model: '' },
      { provider: 'openai', model: 'a', apiKey: 'short' },
      { provider: 'openai', model: 'a', apiKey: 'k'.repeat(501) },
      { provider: 'nope', model: 'a' },
      { provider: 'openai', model: 'a', extra: 1 },
    ];
    for (const b of bad) expect((await put(b)).status, JSON.stringify(b)).toBe(400);
    expect((await put('{not json')).status).toBe(400);
    expect(fs.existsSync(settingsFile())).toBe(false);
  });

  it('accepts a custom http(s) base URL and no key', async () => {
    const res = await put({ provider: 'custom', model: 'm', baseUrl: 'http://10.0.0.5:8080/v1', makeActive: true });
    expect(res.status).toBe(200);
    expect((await res.json()).providers.custom).toMatchObject({ baseUrl: 'http://10.0.0.5:8080/v1', hasKey: false });
  });

  it('makeActive on an incomplete provider gives 400 INCOMPLETE', async () => {
    const res = await put({ provider: 'openai', model: 'a', makeActive: true });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'INCOMPLETE' });
  });
});

describe('POST /api/admin/llm/test', () => {
  const post = (body: unknown, o: Parameters<typeof req>[2] = {}) => POST(req('POST', body, { ...o, url: `${URL_}/test` }));

  it('not_saved when nothing is saved for the provider', async () => {
    const res = await post({ provider: 'openai' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, reason: 'not_saved' });
  });

  it('tests the saved values; ok and reason codes, never provider text', async () => {
    await put({ provider: 'openai', model: 'a', apiKey: KEY });
    fake.complete = async () => ({ text: null, toolCalls: [{ id: '1', name: 'ping', input: {} }] });
    expect(await (await post({ provider: 'openai' })).json()).toEqual({ ok: true });
    fake.complete = async () => { throw Object.assign(new Error(`bad key ${KEY}`), { status: 401 }); };
    const res = await post({ provider: 'openai' });
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: false, reason: 'auth' });
    expect(text).not.toContain(KEY);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('validates body, content-type and origin', async () => {
    expect((await post({ provider: 'nope' })).status).toBe(400);
    expect((await post({ provider: 'openai', model: 'x' })).status).toBe(400);
    expect((await post('x', { ct: 'text/plain' })).status).toBe(415);
    expect((await post({ provider: 'openai' }, { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('/api/admin/llm vertex', () => {
  const sa = () => JSON.stringify({ type: 'service_account', project_id: 'proj-one', client_email: 'a@proj-one.iam.gserviceaccount.com', private_key: PEM, private_key_id: 'kid0000WXYZ' });

  it('accepts a long service account for vertex, but 500 chars max for openai', async () => {
    const long = sa();
    expect(long.length).toBeGreaterThan(500);
    const ok = await put({ provider: 'vertex', model: 'gemini-2.5-flash', apiKey: long, region: 'global' });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.providers.vertex).toMatchObject({ hasKey: true, keyLast4: 'WXYZ', region: 'global' });
    expect(JSON.stringify(body)).not.toContain(PEM_FRAGMENT);
    expect((await put({ provider: 'openai', model: 'm', apiKey: 'k'.repeat(501) })).status).toBe(400);
    expect((await put({ provider: 'vertex', model: 'm', apiKey: 'k'.repeat(10001) })).status).toBe(400);
  });

  it('region on a non-vertex provider, or a bad region, is 400', async () => {
    expect((await put({ provider: 'openai', model: 'm', region: 'global' })).status).toBe(400);
    expect((await put({ provider: 'vertex', model: 'm', region: 'Mars/1' })).status).toBe(400);
  });

  it('an invalid service account gives 400 SA_INVALID with the field and no JSON text', async () => {
    const bad = JSON.stringify({ type: 'service_account', project_id: 'p1', client_email: 'e@x', private_key: 'SECRETPEM-1234567', private_key_id: '' });
    const res = await put({ provider: 'vertex', model: 'm', apiKey: bad });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ code: 'SA_INVALID', field: 'private_key_id' });
    expect(text).not.toContain('SECRETPEM');
  });

  it('Test uses the saved region', async () => {
    await put({ provider: 'vertex', model: 'm', apiKey: sa(), region: 'asia-southeast2' });
    const res = await POST(req('POST', { provider: 'vertex' }, { url: `${URL_}/test` }));
    expect(res.status).toBe(200);
  });
});
