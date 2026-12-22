import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import type { StoredTokens } from '@/server/auth/tokenStore';
import { AppError } from '@/server/types';

vi.mock('@/server/auth/oauth', () => ({ refreshTokens: vi.fn() }));
vi.mock('@/server/auth/tokenStore', () => ({ saveTokens: vi.fn(async () => {}) }));
import { refreshTokens } from '@/server/auth/oauth';
import { AGENT_TIMEOUT_MS, askSalesforce } from './agentClient';

const cfg = { agentUrl: 'http://127.0.0.1:4100', agentSecret: 's'.repeat(40) } as Config;
const tokens: StoredTokens = {
  userId: '005AAAAAAAAAAAA', instanceUrl: 'https://x.my.salesforce.com', accessToken: 'old-token', refreshToken: 'r',
  displayName: 'D', issuedAt: 0,
};
const fresh: StoredTokens = { ...tokens, accessToken: 'new-token' };
const okBody = {
  ok: true, answer: 'Order is Activated.',
  tables: [{ title: 'Order', object: 'Order', columns: [{ field: 'Status', label: 'Status', type: 'picklist' }], rows: [['Activated']], truncated: false }],
  sources: [{ object: 'Order', fields: ['Status'] }],
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetAllMocks();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(refreshTokens).mockResolvedValue(fresh);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('askSalesforce', () => {
  it('POSTs the contract body with the bearer secret and returns a valid result', async () => {
    fetchMock.mockResolvedValueOnce(json(200, okBody));
    const r = await askSalesforce(cfg, tokens, 'status of order 00012345?', 'id');
    expect(r).toEqual(okBody);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:4100/v1/ask');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Bearer ${cfg.agentSecret}`);
    expect(JSON.parse(init.body)).toEqual({
      userId: tokens.userId, instanceUrl: tokens.instanceUrl, accessToken: 'old-token', locale: 'id', question: 'status of order 00012345?', technical: false,
    });
  });

  it('sends technical: true when asked', async () => {
    fetchMock.mockResolvedValueOnce(json(200, okBody));
    await askSalesforce(cfg, tokens, 'q', 'en', undefined, true);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).technical).toBe(true);
  });

  it('passes ok:false results through, including NOT_FOUND answer text', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ok: false, code: 'NOT_FOUND', answer: 'No order matched.' }));
    expect(await askSalesforce(cfg, tokens, 'q', 'en')).toEqual({ ok: false, code: 'NOT_FOUND', answer: 'No order matched.' });
  });

  it.each([400, 401, 413, 500])('maps agent HTTP %i to SF_UNAVAILABLE', async (status) => {
    fetchMock.mockResolvedValueOnce(json(status, status === 500 ? { code: 'SETTINGS_CORRUPT' } : {}));
    expect(await askSalesforce(cfg, tokens, 'q', 'en')).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    expect(refreshTokens).not.toHaveBeenCalled();
  });

  it('maps an invalid 200 body to SF_UNAVAILABLE', async () => {
    for (const body of [{ ok: true, answer: 'x' }, { ok: false, code: 'WHATEVER' }, 'nope', { ok: true, answer: 1, tables: [], sources: [] }]) {
      fetchMock.mockResolvedValueOnce(json(200, body));
      expect(await askSalesforce(cfg, tokens, 'q', 'en')).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    }
    fetchMock.mockResolvedValueOnce(new Response('not json', { status: 200 }));
    expect(await askSalesforce(cfg, tokens, 'q', 'en')).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
  });

  it('maps a network error to SF_UNAVAILABLE', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await askSalesforce(cfg, tokens, 'q', 'en')).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
  });

  it('returns SF_UNAVAILABLE without calling when the agent is not configured', async () => {
    expect(await askSalesforce({ ...cfg, agentUrl: null } as Config, tokens, 'q', 'en')).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('SESSION_EXPIRED triggers exactly one refresh and a retry with the fresh token', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ok: false, code: 'SESSION_EXPIRED' })).mockResolvedValueOnce(json(200, okBody));
    expect(await askSalesforce(cfg, tokens, 'q', 'en')).toEqual(okBody);
    expect(refreshTokens).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).accessToken).toBe('new-token');
  });

  it('a second SESSION_EXPIRED throws AppError SESSION_EXPIRED', async () => {
    fetchMock.mockImplementation(async () => json(200, { ok: false, code: 'SESSION_EXPIRED' }));
    const err = await askSalesforce(cfg, tokens, 'q', 'en').catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('SESSION_EXPIRED');
    expect(refreshTokens).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('times out after 60 s with SF_UNAVAILABLE', async () => {
    expect(AGENT_TIMEOUT_MS).toBe(60_000);
    vi.useFakeTimers();
    fetchMock.mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    }));
    const p = askSalesforce(cfg, tokens, 'q', 'en');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await p).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honours a shorter per-call timeout', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    }));
    let done = false;
    const p = askSalesforce(cfg, tokens, 'q', 'en', 10_000).then((r) => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(done).toBe(true);
    expect(await p).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
  });

  it('a retry after SESSION_EXPIRED gets only what is left of the budget', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockImplementationOnce(() => new Promise((res) => setTimeout(() => res(json(200, { ok: false, code: 'SESSION_EXPIRED' })), 8_000)))
      .mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => {
        init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
      }));
    let done = false;
    const p = askSalesforce(cfg, tokens, 'q', 'en', 10_000).then((r) => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(done).toBe(true);
    expect(await p).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
  });
});

describe('askSalesforce journey', () => {
  const step = { name: 'Manager', status: 'done', actors: ['A'], date: '2026-01-01', waitingDays: null, conditional: false };
  const journey = { process: 'Quote approval', status: 'Approved', plannedKnown: true, steps: [step], earlier: [{ attempt: 1, status: 'Rejected', endedAt: null, endedStep: 'Manager' }] };
  it('accepts a journey and kind journey on tables', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ...okBody, tables: [{ ...okBody.tables[0], kind: 'journey', note: 'n' }], journey }));
    expect(await askSalesforce(cfg, tokens, 'q', 'en')).toMatchObject({ ok: true, journey, tables: [{ kind: 'journey' }] });
  });
  it('accepts an earlier attempt with no number (older history not read)', async () => {
    const j = { ...journey, earlier: [{ ...journey.earlier[0], attempt: null }] };
    fetchMock.mockResolvedValueOnce(json(200, { ...okBody, journey: j }));
    expect(await askSalesforce(cfg, tokens, 'q', 'en')).toMatchObject({ ok: true, journey: j });
  });
  it('rejects 16 steps, 5 earlier over cap, 6 actors and long strings', async () => {
    const bad = [
      { ...journey, steps: Array.from({ length: 16 }, () => step) },
      { ...journey, earlier: Array.from({ length: 5 }, () => journey.earlier[0]) },
      { ...journey, steps: [{ ...step, actors: Array.from({ length: 6 }, () => 'a') }] },
      { ...journey, steps: [{ ...step, name: 'x'.repeat(121) }] },
    ];
    for (const j of bad) {
      fetchMock.mockResolvedValueOnce(json(200, { ...okBody, journey: j }));
      expect(await askSalesforce(cfg, tokens, 'q', 'en')).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    }
  });
});

describe('askSalesforce diagram', () => {
  const diagram = { nodes: [{ id: 'Order', label: 'Order' }, { id: 'Account', label: 'Account' }], edges: [{ from: 'Order', to: 'Account', label: 'AccountId', kind: 'lookup' }] };
  const tbl = { ...okBody.tables[0], kind: 'object_map', note: 'n' };
  it('accepts a diagram and keeps kind and note on tables', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ...okBody, tables: [tbl], diagram }));
    const r = await askSalesforce(cfg, tokens, 'q', 'en', undefined, true);
    expect(r).toMatchObject({ ok: true, diagram, tables: [{ kind: 'object_map', note: 'n' }] });
  });
  it('accepts kind setup on tables (M4)', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ...okBody, tables: [{ ...okBody.tables[0], kind: 'setup' }] }));
    expect(await askSalesforce(cfg, tokens, 'q', 'en', undefined, true)).toMatchObject({ ok: true, tables: [{ kind: 'setup' }] });
  });
  it('rejects more than 30 nodes', async () => {
    const nodes = Array.from({ length: 31 }, (_, i) => ({ id: `O${i}`, label: `O${i}` }));
    fetchMock.mockResolvedValueOnce(json(200, { ...okBody, diagram: { nodes, edges: [] } }));
    expect(await askSalesforce(cfg, tokens, 'q', 'en')).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
  });
});
