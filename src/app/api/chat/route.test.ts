// /api/chat in process: real route, orchestrator, tools, reports, runReport and runSf; only the
// `sf` process and the LLM are fake. No org, no network.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import summary from '@/server/sf/__fixtures__/describe-summary.json';

type Out = { stdout: string } | { fail: { stdout: string; stderr: string } };
type Cb = (err: unknown, out?: { stdout: string; stderr: string }) => void;
const fake = vi.hoisted(() => ({
  sf: (() => ({ stdout: "" })) as (args: string[]) => Out,
  turns: [] as unknown[],
}));
vi.mock('node:child_process', () => ({
  execFile: (_file: string, args: string[], _opts: unknown, cb: Cb) => {
    const r = fake.sf(args);
    if ('fail' in r) cb(Object.assign(new Error('exit 1'), { code: 1, ...r.fail }));
    else cb(null, { stdout: r.stdout, stderr: '' });
  },
}));
vi.mock('@/server/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/llm')>()),
  getProvider: () => ({ complete: async () => fake.turns.shift() ?? { text: null, toolCalls: [] } }),
}));
vi.mock('@/server/log', () => ({ log: { info: vi.fn() } }));
const settingsMock = vi.hoisted(() => ({ fail: false }));
vi.mock('@/server/llm/settings', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/server/llm/settings')>();
  return { ...orig, resolveEffectiveSelection: (cfg: Parameters<typeof orig.resolveEffectiveSelection>[0]) => {
    if (settingsMock.fail) throw new Error('boom');
    return orig.resolveEffectiveSelection(cfg);
  } };
});

import { loadConfig } from '@/server/config';
import { saveTokens } from '@/server/auth/tokenStore';
import { createSessionCookie } from '@/server/auth/session';
import { clearReportCache } from '@/server/sf/reports';
import { POST } from './route';
import { log } from '@/server/log';
import { updateProvider } from '@/server/llm/settings';

const RID = summary.reportMetadata.id;
const DENIED = '00OMS000000DluK2AS';
const [A1, , A3] = summary.reportMetadata.aggregates;
const ok = (result: unknown) => ({ stdout: JSON.stringify({ status: 0, result }) });
const rest = (statusCode: number, body: unknown): Out => {
  const stdout = JSON.stringify({ status: statusCode >= 400 ? 1 : 0, result: { statusCode, headers: {}, body }, warnings: [] });
  return statusCode >= 400 ? { fail: { stdout, stderr: '' } } : { stdout };
};
const call = (name: string, input: unknown) => ({ id: crypto.randomUUID(), name, input });
const turn = (...toolCalls: ReturnType<typeof call>[]) => ({ text: null, toolCalls });
const runBody = (rows: [string, number][]) => ({
  groupingsDown: { groupings: rows.map(([label], i) => ({ key: String(i), label, value: label })) },
  factMap: {
    ...Object.fromEntries(rows.map(([, v], i) => [`${i}!T`, { aggregates: [{ value: v }, { value: 0 }, { value: v }, { value: 1 }] }])),
    'T!T': { aggregates: [{ value: rows.reduce((s, [, v]) => s + v, 0) }, { value: 0 }, { value: rows.reduce((s, [, v]) => s + v, 0) }, { value: rows.length }] },
  },
});

let dir: string;
let cookie: string;
const saved = { ...process.env };
function sfWith(run: Out) {
  fake.sf = (args) => {
    if (args[1] === 'login') return ok({});
    if (args[0] === 'data') {
      return ok({ records: [
        { Id: RID, Name: 'Revenue per Detail Service', Description: null, FolderName: 'AI Chatbot' },
        { Id: DENIED, Name: 'Hidden', Description: null, FolderName: 'AI Chatbot' },
      ] });
    }
    const url = args[3];
    if (url.includes(DENIED)) return rest(403, [{ errorCode: 'FORBIDDEN', message: 'no' }]);
    if (url.endsWith('/describe')) return rest(200, summary);
    return run;
  };
}
async function post(question = 'private question', withCookie = true, extra: Record<string, unknown> = {}) {
  const req = new NextRequest('https://app.example/api/chat', {
    method: 'POST', body: JSON.stringify({ question, locale: 'en', ...extra }),
    headers: { 'content-type': 'application/json', ...(withCookie ? { cookie: `cb_session=${cookie}` } : {}) },
  });
  const res = await POST(req);
  const text = await res.text();
  return { res, text, events: text.split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
}

beforeEach(async () => {
  clearReportCache();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-chat-'));
  Object.assign(process.env, {
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://app.example/api/auth/callback', DATA_DIR: dir,
    SESSION_SECRET: 's'.repeat(40), TOKEN_ENC_KEY: crypto.randomBytes(32).toString('base64'),
    LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'k', CHATBOT_FOLDERS: 'AI Chatbot',
  });
  const cfg = loadConfig();
  await saveTokens(cfg, { userId: '005U', instanceUrl: 'https://example.my.salesforce.com', accessToken: 'at', refreshToken: 'rt', displayName: 'U', issuedAt: Date.now() });
  cookie = createSessionCookie(cfg, '005U');
});
afterEach(() => { settingsMock.fail = false; process.env = { ...saved }; fs.rmSync(dir, { recursive: true, force: true }); });

describe('POST /api/chat (in process)', () => {
  it('streams finding, running and the answer; the FORBIDDEN report is skipped, not fatal', async () => {
    sfWith(rest(200, runBody([['Service A', 3e9], ['Service B', 1e9]])));
    fake.turns = [
      turn(call('list_reports', {})),
      turn(call('run_report', { report_id: RID, date_range: { literal: 'THIS_YEAR' } })),
      turn(call('final_answer', { report_ids: [RID], text: 'Total is {{total:s!CDF1}}.', headline_aggregate: A3,
        chart: { type: 'bar', group_level: 0, aggregates: [A1], sort: 'desc' } })),
    ];
    const { res, events } = await post();
    expect(res.headers.get('content-type')).toBe('application/x-ndjson');
    expect(events.map((e) => e.type)).toEqual(['step', 'step', 'answer']);
    expect(events[1]).toEqual({ type: 'step', step: 'running', reportName: 'Revenue per Detail Service', ref: 'r1' });
    expect(events[2].answer.text).toBe('Total is 4B.');
    expect(events[2].answer.sources[0].reportId).toBe(RID);
    expect(events[2].answer.followUps[0].question).toMatch(/^Show Revenue per Detail Service for /);
  });

  it('without any LLM configured, streams one LLM_NOT_CONFIGURED error after the session check', async () => {
    delete process.env.LLM_PROVIDER; delete process.env.LLM_MODEL; delete process.env.LLM_API_KEY;
    const { res, events } = await post();
    expect(res.headers.get('content-type')).toBe('application/x-ndjson');
    expect(events).toEqual([{ type: 'error', code: 'LLM_NOT_CONFIGURED' }]);
    const noCookie = await post('q', false);
    expect(noCookie.res.status).toBe(401);
  });

  it('answer events carry the effective model, and the request log has provider and model', async () => {
    delete process.env.LLM_PROVIDER; delete process.env.LLM_MODEL; delete process.env.LLM_API_KEY;
    await updateProvider(loadConfig(), '005U', { provider: 'gemini', model: 'm1', apiKey: 'dummy-key-12345', makeActive: true });
    sfWith(rest(200, runBody([['Service A', 3e9]])));
    fake.turns = [
      turn(call('list_reports', {})),
      turn(call('run_report', { report_id: RID, date_range: { literal: 'THIS_YEAR' } })),
      turn(call('final_answer', { report_ids: [RID], text: 'x', headline_aggregate: A3, chart: null })),
    ];
    const { events } = await post();
    expect(events.at(-1).type).toBe('answer');
    expect(events.at(-1).model).toEqual({ provider: 'gemini', model: 'm1' });
    expect(vi.mocked(log.info)).toHaveBeenCalledWith(expect.objectContaining({ provider: 'gemini', model: 'm1' }));
  });

  it('a failure reading the settings streams LLM_ERROR and logs only the event name', async () => {
    settingsMock.fail = true;
    const { res, events } = await post();
    expect(res.status).toBe(200);
    expect(events).toEqual([{ type: 'error', code: 'LLM_ERROR' }]);
    expect(vi.mocked(log.info)).toHaveBeenCalledWith({ event: 'llm_settings_read_failed' });
  });

  it('NO_DATA reaches the stream, and an invalid model date never appears in a step', async () => {
    sfWith(rest(200, runBody([])));
    fake.turns = [
      turn(call('list_reports', {})),
      turn(call('run_report', { report_id: RID, date_range: { start: '2025-13-01', end: '2025-13-31' } })),
      turn(call('run_report', { report_id: RID, date_range: { literal: 'THIS_MONTH' } })),
      turn(call('final_answer', { report_ids: [RID], text: 'x', headline_aggregate: A1, chart: null })),
    ];
    const { text, events } = await post();
    expect(events.at(-1)).toEqual({ type: 'error', code: 'NO_DATA' });
    expect(text).not.toContain('2025-13');
  });

  it('an expired session on a Salesforce call that cannot be refreshed ends as SESSION_EXPIRED', async () => {
    sfWith({ fail: { stdout: '', stderr: 'Error (INVALID_SESSION_ID): Session expired or invalid' } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })));
    try {
      fake.turns = [
        turn(call('list_reports', {})),
        turn(call('run_report', { report_id: RID })),
        turn(call('final_answer', { report_ids: [RID], text: 'x', headline_aggregate: A1, chart: null })),
      ];
      const { events } = await post();
      expect(events.at(-1)).toEqual({ type: 'error', code: 'SESSION_EXPIRED' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a misconfigured token refresh gives the AUTH_ERROR code, not a generic one', async () => {
    const cfg = loadConfig();
    await saveTokens(cfg, { userId: '005U', instanceUrl: 'https://example.my.salesforce.com', accessToken: 'at', refreshToken: 'rt', displayName: 'U', issuedAt: 0 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_client_id' }), { status: 400 })));
    try {
      const { res, text } = await post();
      expect(res.status).toBe(502);
      expect(JSON.parse(text)).toEqual({ code: 'AUTH_ERROR' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('no session cookie gives 401 with code SESSION_EXPIRED', async () => {
    const { res, text } = await post('q', false);
    expect(res.status).toBe(401);
    expect(JSON.parse(text)).toEqual({ code: 'SESSION_EXPIRED' });
  });

  it('accepts an optional conversationId (string, at most 40 chars) and answers without context for now', async () => {
    sfWith(rest(200, runBody([['Service A', 3e9]])));
    fake.turns = [turn(call('final_answer', { report_ids: ['NONE'], text: 'x', headline_aggregate: A1, chart: null }))];
    const { res, events } = await post('q', true, { conversationId: 'c'.repeat(40) });
    expect(res.status).toBe(200);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'NO_MATCH' });
    expect(vi.mocked(log.info)).toHaveBeenCalledWith(expect.objectContaining({ event: 'chat', contextTurns: 0 }));
    expect((await post('q', true, { conversationId: 'c'.repeat(41) })).res.status).toBe(400);
    expect((await post('q', true, { conversationId: 7 })).res.status).toBe(400);
    expect((await post('q', true, { conversationId: '' })).res.status).toBe(400);
  });
});
