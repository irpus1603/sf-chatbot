import type { AddressInfo } from 'node:net';
import type http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import { log } from '@/server/log';
import { AppError } from '@/server/types';
import { DEFAULT_SETTINGS } from './settings';
import { createAgentServer, type AgentDeps } from './server';

const SECRET = 's'.repeat(40);
const cfg = { agentSecret: SECRET, agentPort: 0, sfLoginUrl: 'https://acme.my.salesforce.com', dataDir: '/nonexistent', sfApiVersion: 'v62.0' } as unknown as Config & { agentPort: number };
const UID = '005000000000001AAA';
const goodBody = () => ({ userId: 'ignored', instanceUrl: 'https://acme.my.salesforce.com', accessToken: 'tok', locale: 'en', question: 'Where is PO 123?' });

let server: http.Server;
let base: string;
async function start(deps: AgentDeps) {
  server = createAgentServer(cfg, deps);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const call = (path: string, init: RequestInit & { auth?: string | null } = {}) => {
  const { auth = `Bearer ${SECRET}`, ...rest } = init;
  return fetch(base + path, { ...rest, headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}), ...(rest.headers as object) } });
};
const post = (body: unknown, auth?: string | null) => call('/v1/ask', { method: 'POST', body: JSON.stringify(body), auth });

let logSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { logSpy = vi.spyOn(log, 'info').mockImplementation(() => {}); });
afterEach(async () => { logSpy.mockRestore(); await new Promise((r) => server.close(r)); });

const okResult = { ok: true as const, answer: 'a', tables: [], sources: [{ object: 'Order', fields: ['Id'] }, { object: 'Order', fields: ['Name'] }, { object: 'Account', fields: ['Name'] }] };

describe('agent server', () => {
  it('rejects missing or wrong bearer with 401', async () => {
    const ask = vi.fn(); await start({ ask, whoami: async () => UID });
    expect((await post(goodBody(), null)).status).toBe(401);
    expect((await post(goodBody(), 'Bearer nope')).status).toBe(401);
    expect(ask).not.toHaveBeenCalled();
  });

  it('rejects another host with 400 and never asks', async () => {
    const ask = vi.fn(); await start({ ask, whoami: async () => UID });
    const r = await post({ ...goodBody(), instanceUrl: 'https://evil.example.com' });
    expect(r.status).toBe(400);
    expect(ask).not.toHaveBeenCalled();
  });

  it('rejects a 1001-character question with 400', async () => {
    const ask = vi.fn(); await start({ ask, whoami: async () => UID });
    expect((await post({ ...goodBody(), question: 'x'.repeat(1001) })).status).toBe(400);
    expect(ask).not.toHaveBeenCalled();
  });

  it('rejects a 17 KB body with 413', async () => {
    const ask = vi.fn(); await start({ ask, whoami: async () => UID });
    expect((await post({ ...goodBody(), question: 'x'.repeat(17 * 1024) })).status).toBe(413);
    expect(ask).not.toHaveBeenCalled();
  });

  it('rejects non-JSON content with 400', async () => {
    await start({ ask: vi.fn(), whoami: async () => UID });
    const r = await call('/v1/ask', { method: 'POST', body: 'hi', headers: { 'content-type': 'text/plain' } });
    expect(r.status).toBe(400);
  });

  it('uses the whoami id as ctx.userId and caches it', async () => {
    const ask = vi.fn(async (..._a: unknown[]) => okResult);
    const whoami = vi.fn(async () => UID);
    await start({ ask, whoami });
    expect((await post(goodBody())).status).toBe(200);
    expect((await post(goodBody())).status).toBe(200);
    expect(ask.mock.calls[0][1]).toMatchObject({ userId: UID, accessToken: 'tok' });
    expect(whoami).toHaveBeenCalledTimes(1);
  });

  it('passes through ask SESSION_EXPIRED as 200', async () => {
    await start({ ask: async () => ({ ok: false, code: 'SESSION_EXPIRED' }), whoami: async () => UID });
    const r = await post(goodBody());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: false, code: 'SESSION_EXPIRED' });
  });

  it('passes technical to ask: true as true, missing as false, a non-boolean is 400', async () => {
    const ask = vi.fn(async (..._a: unknown[]) => okResult);
    await start({ ask, whoami: async () => UID });
    expect((await post({ ...goodBody(), technical: true })).status).toBe(200);
    expect((await post(goodBody())).status).toBe(200);
    expect(ask.mock.calls[0][2]).toMatchObject({ technical: true });
    expect(ask.mock.calls[1][2]).toMatchObject({ technical: false });
    const r = await post({ ...goodBody(), technical: 'yes' });
    expect([r.status, await r.json()]).toEqual([400, { code: 'INVALID_INPUT' }]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('answers whoami failures with 200 and does not cache them', async () => {
    const ask = vi.fn(async () => okResult);
    const whoami = vi.fn<(u: string, t: string) => Promise<string>>()
      .mockRejectedValueOnce(new AppError('SESSION_EXPIRED', 'x'))
      .mockRejectedValueOnce(new Error('net'))
      .mockResolvedValue(UID);
    await start({ ask, whoami });
    expect(await (await post(goodBody())).json()).toEqual({ ok: false, code: 'SESSION_EXPIRED' });
    expect(await (await post(goodBody())).json()).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    expect(ask).not.toHaveBeenCalled();
    expect((await post(goodBody())).status).toBe(200);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('rejects a user id that is not a Salesforce Id', async () => {
    const ask = vi.fn();
    await start({ ask, whoami: async () => '../etc' });
    expect(await (await post(goodBody())).json()).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('maps SETTINGS_CORRUPT from ask to 500 and other throws to SF_UNAVAILABLE', async () => {
    const ask = vi.fn().mockRejectedValueOnce(new AppError('SETTINGS_CORRUPT', 'x')).mockRejectedValueOnce(new Error('secret record data'));
    await start({ ask, whoami: async () => UID, settings: { read: async () => DEFAULT_SETTINGS, write: async () => DEFAULT_SETTINGS } });
    let r = await post(goodBody());
    expect([r.status, await r.json()]).toEqual([500, { code: 'SETTINGS_CORRUPT' }]);
    r = await post(goodBody());
    expect([r.status, await r.json()]).toEqual([500, { code: 'SF_UNAVAILABLE' }]);
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('secret record data');
    expect(logSpy.mock.calls.map((c: unknown[]) => c[0])).toContainEqual({ event: 'agent_error', name: 'Error', errCode: undefined });
  });

  it('GET settings: 500 when corrupt, 200 otherwise', async () => {
    let corrupt = true;
    await start({ settings: { read: async () => { if (corrupt) throw new AppError('SETTINGS_CORRUPT', 'x'); return DEFAULT_SETTINGS; }, write: async () => DEFAULT_SETTINGS } });
    let r = await call('/v1/settings');
    expect([r.status, await r.json()]).toEqual([500, { code: 'SETTINGS_CORRUPT' }]);
    corrupt = false;
    r = await call('/v1/settings');
    expect(r.status).toBe(200);
  });

  it('PUT settings: bad rule gives 400, bad actor gives 400, good saves and logs without content', async () => {
    const { writeAgentSettings } = await import('./settings');
    const write = vi.fn((c: Config, a: string, i: unknown) => writeAgentSettings({ ...c, dataDir: '/nonexistent/x' } as Config, a, i));
    await start({ settings: { read: async () => DEFAULT_SETTINGS, write } });
    const put = (b: unknown) => call('/v1/settings', { method: 'PUT', body: JSON.stringify(b) });
    const bad = await put({ actorUserId: 'u', settings: { instructions: '', rules: [{ name: '', text: 'x' }], blockedFields: [] } });
    expect(bad.status).toBe(400);
    expect((await bad.json()).code).toBe('INVALID_INPUT');
    expect((await put({ actorUserId: '', settings: {} })).status).toBe(400);
    expect((await put({ actorUserId: 5, settings: {} })).status).toBe(400);
    const ok = vi.fn(async () => DEFAULT_SETTINGS);
    await new Promise((r) => server.close(r));
    await start({ settings: { read: async () => DEFAULT_SETTINGS, write: ok } });
    expect((await put({ actorUserId: 'u1', settings: { instructions: 'SECRETTEXT', rules: [], blockedFields: [] } })).status).toBe(200);
    expect(logSpy).toHaveBeenCalledWith({ event: 'agent_settings_saved', actor: 'u1' });
  });

  it('serves healthz and 404s everything else', async () => {
    await start({});
    const h = await call('/healthz', { auth: null });
    expect([h.status, await h.text()]).toEqual([200, 'ok']);
    expect((await call('/nope')).status).toBe(404);
  });

  it('logs one line with distinct object names and no question text', async () => {
    await start({ ask: async () => okResult, whoami: async () => UID });
    await post({ ...goodBody(), question: 'ZZQUESTIONZZ about PO 9' });
    const lines = logSpy.mock.calls.map((c: unknown[]) => c[0] as Record<string, unknown>).filter((l: Record<string, unknown>) => l.event === 'agent_ask');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ code: 'OK', sfCalls: 0, objects: ['Order', 'Account'] });
    expect(lines[0]).toMatchObject({ llmMs: [], sfMs: [] });
    expect(typeof lines[0].ms).toBe('number');
    const dump = JSON.stringify(logSpy.mock.calls);
    for (const s of ['ZZQUESTIONZZ', 'tok', UID, 'acme']) expect(dump).not.toContain(s);
  });
  it('rejects malformed JSON with a JSON content type as 400 INVALID_INPUT', async () => {
    await start({ ask: vi.fn(), whoami: async () => UID });
    const r = await call('/v1/ask', { method: 'POST', body: '{not json' });
    expect([r.status, await r.json()]).toEqual([400, { code: 'INVALID_INPUT' }]);
  });
});

describe('default identity lookup', () => {
  const realFetch = globalThis.fetch;
  const sf = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const ask = vi.fn(async (..._a: unknown[]) => okResult);
  beforeEach(async () => {
    sf.mockReset(); ask.mockClear();
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (String(url).startsWith('http://127.0.0.1') ? realFetch(url, init) : sf(String(url), init)));
    await start({ ask });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const result = async () => (await post(goodBody())).json();

  it('calls userinfo on the instance with the bearer token and uses the id', async () => {
    sf.mockResolvedValue(json(200, { user_id: UID }));
    expect((await post(goodBody())).status).toBe(200);
    expect(sf).toHaveBeenCalledTimes(1);
    expect(sf.mock.calls[0][0]).toBe('https://acme.my.salesforce.com/services/oauth2/userinfo');
    expect((sf.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(ask.mock.calls[0][1]).toMatchObject({ userId: UID });
  });

  it('maps 401 to SESSION_EXPIRED', async () => {
    sf.mockResolvedValue(json(401, {}));
    expect(await result()).toEqual({ ok: false, code: 'SESSION_EXPIRED' });
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([
    ['network error', () => Promise.reject(new Error('down'))],
    ['500', () => Promise.resolve(json(500, {}))],
    ['missing user_id', () => Promise.resolve(json(200, {}))],
    ['non-string user_id', () => Promise.resolve(json(200, { user_id: 5 }))],
    ['non-Id user_id', () => Promise.resolve(json(200, { user_id: '../x' }))],
    ['non-JSON body', () => Promise.resolve(new Response('<html>', { status: 200 }))],
  ])('fails closed with SF_UNAVAILABLE on %s', async (_n, impl) => {
    sf.mockImplementation(impl);
    expect(await result()).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('caches a success but not a failure', async () => {
    sf.mockResolvedValueOnce(json(500, {})).mockResolvedValue(json(200, { user_id: UID }));
    expect(await result()).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    expect((await post(goodBody())).status).toBe(200);
    expect((await post(goodBody())).status).toBe(200);
    expect(sf).toHaveBeenCalledTimes(2);
  });
});
