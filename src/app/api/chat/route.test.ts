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
vi.mock('@/server/orchestrator', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/server/orchestrator')>();
  return { ...orig, answerQuestion: vi.fn(orig.answerQuestion) };
});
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
import { recordSignIn, setRole } from '@/server/auth/users';
import { createSessionCookie } from '@/server/auth/session';
import { clearReportCache } from '@/server/sf/reports';
import { POST } from './route';
import { log } from '@/server/log';
import { updateProvider } from '@/server/llm/settings';
import * as orchestrator from '@/server/orchestrator';
import { appendTurn, createChat, getChat, listChats } from '@/server/history/store';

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
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://app.example/api/auth/callback', DATA_DIR: dir, SF_TRANSPORT: 'cli',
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
    expect(events.map((e) => e.type)).toEqual(['conversation', 'step', 'step', 'answer']);
    expect(events[2]).toEqual({ type: 'step', step: 'running', reportName: 'Revenue per Detail Service', ref: 'r1' });
    expect(events[3].answer.text).toBe('Total is 4B.');
    expect(events[3].answer.sources[0].reportId).toBe(RID);
    expect(events[3].answer.followUps[0].question).toMatch(/^Show Revenue per Detail Service for /);
  });

  it('a cross-origin POST gives 403 and answers nothing', async () => {
    const req = new NextRequest('https://app.example/api/chat', {
      method: 'POST', body: JSON.stringify({ question: 'q', locale: 'en' }),
      headers: { 'content-type': 'application/json', origin: 'https://evil.example', cookie: `cb_session=${cookie}` },
    });
    expect((await POST(req)).status).toBe(403);
    expect(await listChats(loadConfig(), '005U')).toEqual([]);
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

  it('accepts an optional conversationId (string, at most 40 chars) and answers (an unknown id starts a new chat)', async () => {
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

  it('gives the orchestrator the signed-in user\'s setup role (canUseSetupTools)', async () => {
    fake.turns = [turn(call('final_answer', { report_ids: ['NONE'], text: 'x', headline_aggregate: A1, chart: null }))];
    await post('q');
    const deps = () => vi.mocked(orchestrator.answerQuestion).mock.calls.at(-1)![0];
    expect(await deps().isTechnical!()).toBe(false);
    await recordSignIn(loadConfig(), { userId: '005U', displayName: 'U' });
    await setRole(loadConfig(), 'admin', '005U', 'technical');
    fake.turns = [turn(call('final_answer', { report_ids: ['NONE'], text: 'x', headline_aggregate: A1, chart: null }))];
    await post('q');
    expect(await deps().isTechnical!()).toBe(true);
  });

  describe('chat history', () => {
    const answerTurns = (text: string) => [
      turn(call('list_reports', {})),
      turn(call('run_report', { report_id: RID, date_range: { literal: 'THIS_YEAR' } })),
      turn(call('final_answer', { report_ids: [RID], text, headline_aggregate: A3, chart: null })),
    ];
    const lastContext = () => vi.mocked(orchestrator.answerQuestion).mock.calls.at(-1)![0].context;

    it('a first question announces the conversation, then answers, and stores one turn', async () => {
      sfWith(rest(200, runBody([['Service A', 3e9]])));
      fake.turns = answerTurns('first');
      const { events } = await post('private question');
      expect(events[0]).toMatchObject({ type: 'conversation', title: 'private question' });
      expect(events.at(-1).type).toBe('answer');
      const chat = await getChat(loadConfig(), '005U', events[0].id);
      expect(chat!.turns).toHaveLength(1);
      expect(chat!.turns[0]).toMatchObject({ question: 'private question', model: { provider: 'openai', model: 'm' } });
      expect(chat!.turns[0].answer!.text).toBe('first');
    });

    it('a clarification streams a clarify event, is saved as a clarify turn, and the next context says "Assistant asked:"', async () => {
      sfWith(rest(200, runBody([['Service A', 3e9]])));
      fake.turns = [turn(call('ask_user', { reason: 'ambiguous', question: 'Which segment?', choices: ['Cloud', 'Voice'] }))];
      const { events } = await post('sales?');
      expect(events.map((e) => e.type)).toEqual(['conversation', 'clarify']);
      expect(events[1]).toEqual({ type: 'clarify', reason: 'ambiguous', question: 'Which segment?', choices: ['Cloud', 'Voice'] });
      const id = events[0].id;
      const turns = (await getChat(loadConfig(), '005U', id))!.turns;
      expect(turns).toHaveLength(1);
      expect(turns[0]).toMatchObject({ question: 'sales?', clarify: { reason: 'ambiguous', question: 'Which segment?', choices: ['Cloud', 'Voice'] } });
      expect(turns[0].answer).toBeUndefined();
      expect(turns[0].error).toBeUndefined();
      fake.turns = answerTurns('done');
      await post('Cloud', true, { conversationId: id });
      expect(lastContext()?.[0]).toMatchObject({ question: 'sales?', clarify: { question: 'Which segment?', choices: ['Cloud', 'Voice'] } });
      expect(vi.mocked(log.info).mock.calls.some(([f]) => (f as { clarify?: string }).clarify === 'ambiguous')).toBe(true);
    });

    it('a reply streams a reply event, is saved as a reply turn, and the next context says "Assistant replied:"', async () => {
      fake.turns = [turn(call('reply', { text: 'Hello! Ask me about your Reports.' }))];
      const { events } = await post('hi');
      expect(events.map((e) => e.type)).toEqual(['conversation', 'reply']);
      const id = events[0].id;
      const turns = (await getChat(loadConfig(), '005U', id))!.turns;
      expect(turns).toHaveLength(1);
      expect(turns[0]).toMatchObject({ question: 'hi', reply: 'Hello! Ask me about your Reports.' });
      expect(turns[0].answer).toBeUndefined();
      expect(turns[0].error).toBeUndefined();
      fake.turns = answerTurns('done');
      await post('revenue?', true, { conversationId: id });
      expect(lastContext()?.[0]).toMatchObject({ question: 'hi', reply: 'Hello! Ask me about your Reports.' });
      expect(vi.mocked(log.info).mock.calls.some(([f]) => (f as { reply?: boolean }).reply === true)).toBe(true);
    });

    it('a second question with the id passes the earlier turns as context and stores a second turn', async () => {
      sfWith(rest(200, runBody([['Service A', 3e9]])));
      fake.turns = answerTurns('first');
      const id = (await post('one')).events[0].id;
      fake.turns = answerTurns('second');
      const { events } = await post('two', true, { conversationId: id });
      expect(events.some((e) => e.type === 'conversation')).toBe(false);
      expect(lastContext()).toHaveLength(1);
      expect(lastContext()?.[0]).toMatchObject({ question: 'one', answerText: 'first' });
      expect((await getChat(loadConfig(), '005U', id))!.turns.map((t) => t.question)).toEqual(['one', 'two']);
    });

    it('another user\'s id starts a new chat and leaves the old one untouched', async () => {
      const cfg = loadConfig();
      const other = await createChat(cfg, '005OTHER', 'theirs');
      sfWith(rest(200, runBody([['Service A', 3e9]])));
      fake.turns = answerTurns('mine');
      const { events } = await post('q', true, { conversationId: other.id });
      expect(events[0]).toMatchObject({ type: 'conversation' });
      expect(events[0].id).not.toBe(other.id);
      expect(lastContext()).toEqual([]);
      expect((await getChat(cfg, '005OTHER', other.id))!.turns).toEqual([]);
    });

    it('a failed answer is saved with its error code', async () => {
      sfWith(rest(200, runBody([])));
      fake.turns = [turn(call('final_answer', { report_ids: ['NONE'], text: 'x', headline_aggregate: A1, chart: null }))];
      const { events } = await post('q');
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'NO_MATCH' });
      const chat = await getChat(loadConfig(), '005U', events[0].id);
      expect(chat!.turns[0].error!.code).toBe('NO_MATCH');
      expect(chat!.turns[0].answer).toBeUndefined();
    });

    it('a full chat gives CHAT_FULL before the AI is called, and saves nothing', async () => {
      const cfg = loadConfig();
      const c = await createChat(cfg, '005U', 'full');
      for (let i = 0; i < 30; i++) await appendTurn(cfg, '005U', c.id, { question: `q${i}`, error: { code: 'NO_DATA' }, at: i });
      vi.mocked(orchestrator.answerQuestion).mockClear();
      const { events } = await post('one more', true, { conversationId: c.id });
      expect(events).toEqual([{ type: 'error', code: 'CHAT_FULL' }]);
      expect(orchestrator.answerQuestion).not.toHaveBeenCalled();
      expect((await getChat(cfg, '005U', c.id))!.turns).toHaveLength(30);
    });

    it('rejected requests create no chat', async () => {
      await post('q', false);
      await post('q', true, { conversationId: 7 });
      delete process.env.LLM_PROVIDER; delete process.env.LLM_MODEL; delete process.env.LLM_API_KEY;
      await post('q');
      expect(await listChats(loadConfig(), '005U')).toEqual([]);
    });

    it('a history failure is logged by name only and the answer still arrives', async () => {
      sfWith(rest(200, runBody([['Service A', 3e9]])));
      fake.turns = answerTurns('ok');
      fs.mkdirSync(path.join(dir, 'history'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'history', 'x'), '');
      fs.chmodSync(path.join(dir, 'history'), 0o500);
      try {
        const { events } = await post('secret words');
        expect(events.at(-1).type).toBe('answer');
        expect(vi.mocked(log.info)).toHaveBeenCalledWith({ event: 'history_read_failed' });
        expect(JSON.stringify(vi.mocked(log.info).mock.calls)).not.toContain('secret words');
      } finally { fs.chmodSync(path.join(dir, 'history'), 0o700); }
    });
  });
});
