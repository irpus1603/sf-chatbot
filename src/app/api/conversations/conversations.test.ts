// /api/conversations in process: real routes, session and history store.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/server/log', () => ({ log: { info: vi.fn() } }));

import { loadConfig, type Config } from '@/server/config';
import { saveTokens } from '@/server/auth/tokenStore';
import { createSessionCookie } from '@/server/auth/session';
import { appendTurn, createChat } from '@/server/history/store';
import { GET } from './route';
import { GET as GET1, PATCH, DELETE } from './[id]/route';

const URL_ = 'https://app.example/api/conversations';
let dir: string;
let cfg: Config;
let alice: string;
const saved = { ...process.env };

const tok = (userId: string) => ({
  userId, instanceUrl: 'https://example.my.salesforce.com', accessToken: 'at-secret', refreshToken: 'rt-secret', displayName: 'U', issuedAt: Date.now(),
});
function req(method: string, o: { body?: unknown; cookie?: string | null; origin?: string; id?: string } = {}) {
  const headers: Record<string, string> = {};
  if (o.cookie !== null) headers.cookie = `cb_session=${o.cookie ?? alice}`;
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  if (o.origin) headers.origin = o.origin;
  return new NextRequest(o.id ? `${URL_}/${o.id}` : URL_, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const turn = { question: 'q one', answer: 'a one', at: 5 } as never;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-conv-'));
  Object.assign(process.env, {
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://app.example/api/auth/callback', DATA_DIR: dir,
    SESSION_SECRET: 's'.repeat(40), TOKEN_ENC_KEY: crypto.randomBytes(32).toString('base64'),
  });
  cfg = loadConfig();
  await saveTokens(cfg, tok('005ALICE'));
  await saveTokens(cfg, tok('005BOB'));
  alice = createSessionCookie(cfg, '005ALICE');
});
afterEach(() => { process.env = { ...saved }; fs.rmSync(dir, { recursive: true, force: true }); });

describe('/api/conversations', () => {
  it('signed out gives 401 on every method', async () => {
    expect((await GET(req('GET', { cookie: null }))).status).toBe(401);
    expect((await GET1(req('GET', { cookie: null, id: 'x' }), ctx('x'))).status).toBe(401);
    expect((await PATCH(req('PATCH', { cookie: null, id: 'x', body: { title: 'x' } }), ctx('x'))).status).toBe(401);
    expect((await DELETE(req('DELETE', { cookie: null, id: 'x' }), ctx('x'))).status).toBe(401);
  });

  it('lists the caller\'s chats only, no-store', async () => {
    const mine = await createChat(cfg, '005ALICE', 'hello');
    await createChat(cfg, '005BOB', 'secret');
    const res = await GET(req('GET'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(((await res.json()) as { chats: { id: string }[] }).chats.map((c) => c.id)).toEqual([mine.id]);
  });

  it('gets own chat with turns', async () => {
    const c = await createChat(cfg, '005ALICE', 'hello');
    await appendTurn(cfg, '005ALICE', c.id, turn);
    const body = await (await GET1(req('GET', { id: c.id }), ctx(c.id))).json() as { summary: { id: string }; turns: unknown[] };
    expect(body.summary.id).toBe(c.id);
    expect(body.turns).toHaveLength(1);
  });

  it('another user\'s id and malformed ids give 404 for get, rename and delete', async () => {
    const theirs = await createChat(cfg, '005BOB', 'secret');
    for (const id of [theirs.id, '../etc/passwd', 'nope']) {
      expect((await GET1(req('GET', { id }), ctx(id))).status).toBe(404);
      expect((await PATCH(req('PATCH', { id, body: { title: 'x' } }), ctx(id))).status).toBe(404);
      expect((await DELETE(req('DELETE', { id }), ctx(id))).status).toBe(404);
    }
    const { getChat } = await import('@/server/history/store');
    expect(await getChat(cfg, '005BOB', theirs.id)).not.toBeNull();
  });

  it('renames and returns the summary', async () => {
    const c = await createChat(cfg, '005ALICE', 'hello');
    const res = await PATCH(req('PATCH', { id: c.id, body: { title: 'New name' } }), ctx(c.id));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { title: string }).title).toBe('New name');
  });

  it('rejects bad titles with 400', async () => {
    const c = await createChat(cfg, '005ALICE', 'hello');
    for (const body of [{ title: '' }, { title: 'x'.repeat(81) }, { title: 5 }, { title: 'ok', extra: 1 }, {}]) {
      expect((await PATCH(req('PATCH', { id: c.id, body }), ctx(c.id))).status).toBe(400);
    }
  });

  it('deletes with 204, then get gives 404', async () => {
    const c = await createChat(cfg, '005ALICE', 'hello');
    const res = await DELETE(req('DELETE', { id: c.id }), ctx(c.id));
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await GET1(req('GET', { id: c.id }), ctx(c.id))).status).toBe(404);
  });

  it('cross-origin PATCH and DELETE give 403 and change nothing', async () => {
    const c = await createChat(cfg, '005ALICE', 'hello');
    const origin = 'https://evil.example';
    expect((await PATCH(req('PATCH', { id: c.id, origin, body: { title: 'x' } }), ctx(c.id))).status).toBe(403);
    expect((await DELETE(req('DELETE', { id: c.id, origin }), ctx(c.id))).status).toBe(403);
    expect((await GET1(req('GET', { id: c.id }), ctx(c.id))).status).toBe(200);
  });

  it('PATCH without a JSON content type gives 415', async () => {
    const c = await createChat(cfg, '005ALICE', 'hello');
    const r = new NextRequest(`${URL_}/${c.id}`, { method: 'PATCH', headers: { cookie: `cb_session=${alice}`, 'content-type': 'text/plain' }, body: '{"title":"x"}' });
    expect((await PATCH(r, ctx(c.id))).status).toBe(415);
  });
});
