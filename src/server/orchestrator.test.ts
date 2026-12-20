import { describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import type { LlmProvider, LlmTurn } from '@/server/llm';
import type { ToolOutput } from '@/server/tools/tools';
import type { GroupedResult, ReportInfo, UserCtx } from '@/server/types';
vi.mock('@/server/catalog/store', () => ({ readCatalog: vi.fn(async () => ({ version: 1, reports: {}, skills: {}, records: { objects: {} } })) }));
import { readCatalog } from '@/server/catalog/store';
import { answerQuestion, buildSystemPrompt, type ChatEvent } from './orchestrator';

const AMT = 's!CDF1';
const RID = '00OAAAAAAAAAAAA'; // 15-char id
const TOKEN = 'tok-SECRET-123';
const cfg = { currency: 'IDR' } as Config;
const ctx: UserCtx = { userId: 'u1', instanceUrl: 'https://x.example', accessToken: TOKEN };
const info: ReportInfo = {
  id: RID, name: 'Revenue by Segment', description: '', folder: 'F', format: 'SUMMARY', supported: true,
  groupings: [{ field: 'SEGMENT', label: 'Segment', level: 0, axis: 'down' }],
  aggregates: [{ key: AMT, label: 'Amount', dataType: 'currency', uniqueCount: false }],
  dateFilter: null, filterableFields: [{ field: 'SEGMENT', label: 'Segment', dataType: 'string' }],
  url: 'https://x.example/lightning/r/Report/x/view',
  notes: '', added: false,
};
const result: GroupedResult = {
  reportId: RID, reportName: info.name, url: info.url, fetchedAt: '2026-12-19T01:00:00Z',
  rows: [{ groups: [{ field: 'SEGMENT', label: 'Segment', value: 'Cloud' }], values: { [AMT]: 2e9 } }],
  subtotals: [], grandTotal: { [AMT]: 2e9 }, effective: { dateRange: 'This Fiscal Quarter', filters: [] },
};
const names = ['A', 'B', 'C', 'D'];
const list: ToolOutput = { ok: true, data: [{ id: RID, name: info.name }, ...names.map((n, i) => ({ id: `ID${i}`, name: n }))] };
const final = (over: Record<string, unknown> = {}) => ({
  report_ids: [RID], text: 'Total is {{total:s!CDF1}}.', headline_aggregate: AMT,
  chart: { type: 'bar', group_level: 0, aggregates: [AMT], sort: 'desc' }, ...over,
});
let n = 0;
const tc = (name: string, input: unknown = {}) => ({ id: `c${n++}`, name, input });
const turn = (...calls: ReturnType<typeof tc>[]): LlmTurn => ({ text: null, toolCalls: calls });

function harness(turns: LlmTurn[], overrides: Record<string, ToolOutput> = {}) {
  const queue = [...turns];
  const llm: LlmProvider = { complete: vi.fn(async () => queue.shift() ?? turn(tc('list_reports'))) };
  const outs: Record<string, ToolOutput> = {
    list_reports: list, run_report: { ok: true, data: result }, describe_report: { ok: true, data: info }, ...overrides,
  };
  const dispatch = vi.fn(async (_c: Config, _x: UserCtx, name: string) => outs[name]);
  const lines: string[] = [];
  const logger = { info: (o: Record<string, unknown>) => void lines.push(JSON.stringify(o)) };
  const run = async (q = 'secret question text'): Promise<ChatEvent[]> => {
    const ev: ChatEvent[] = [];
    for await (const e of answerQuestion({ cfg, ctx, llm, dispatch, locale: 'en', logger }, q)) ev.push(e);
    return ev;
  };
  return { run, llm, dispatch, lines };
}

describe('answerQuestion', () => {
  it('happy path: finding, running, answer', async () => {
    const h = harness([
      turn(tc('list_reports')),
      turn(tc('run_report', { report_id: RID, date_range: { literal: 'THIS_YEAR' } })),
      turn(tc('final_answer', final())),
    ]);
    const ev = await h.run();
    expect(ev.map((e) => e.type)).toEqual(['step', 'step', 'answer']);
    expect(ev[1]).toEqual({ type: 'step', step: 'running', reportName: info.name });
    expect(ev[2].type === 'answer' && ev[2].answer.text).toBe('Total is Rp 2B.');
  });

  it('NONE gives NO_MATCH with at most 3 closest', async () => {
    const ev = await harness([turn(tc('list_reports')), turn(tc('final_answer', final({ report_ids: ['NONE'] })))]).run();
    expect(ev.at(-1)).toEqual({ type: 'error', code: 'NO_MATCH', closest: [info.name, 'A', 'B'] });
  });

  it('final_answer for a report never run gives NO_MATCH', async () => {
    const ev = await harness([turn(tc('list_reports')), turn(tc('final_answer', final()))]).run();
    expect(ev.at(-1)).toMatchObject({ type: 'error', code: 'NO_MATCH' });
  });

  it('6 turns without an answer gives LLM_ERROR', async () => {
    const h = harness(Array.from({ length: 7 }, () => turn(tc('list_reports'))));
    const ev = await h.run();
    expect(ev.at(-1)).toEqual({ type: 'error', code: 'LLM_ERROR' });
    expect(h.llm.complete).toHaveBeenCalledTimes(6);
  });

  it('NO_ACCESS dispatch failure then final answer without a run gives NO_ACCESS', async () => {
    const ev = await harness(
      [turn(tc('list_reports')), turn(tc('run_report', { report_id: RID })), turn(tc('final_answer', final()))],
      { run_report: { ok: false, code: 'NO_ACCESS', message: 'nope' } },
    ).run();
    expect(ev.at(-1)).toEqual({ type: 'error', code: 'NO_ACCESS' });
  });

  it('invalid final_answer is bounced back to the LLM and the loop continues', async () => {
    const h = harness([
      turn(tc('list_reports')), turn(tc('run_report', { report_id: RID })),
      turn(tc('final_answer', { report_ids: [RID] })), turn(tc('final_answer', final())),
    ]);
    const ev = await h.run();
    expect(ev.at(-1)?.type).toBe('answer');
    const msgs = (h.llm.complete as any).mock.calls.at(-1)[0];
    expect(JSON.stringify(msgs)).toContain('final_answer did not match the schema');
  });

  it('plain-text turn is nudged', async () => {
    const h = harness([{ text: 'hello', toolCalls: [] }, turn(tc('final_answer', final({ report_ids: ['NONE'] })))]);
    await h.run();
    expect(JSON.stringify((h.llm.complete as any).mock.calls[1][0])).toContain('Use the tools and finish with final_answer.');
  });

  it('LLM failure gives LLM_ERROR', async () => {
    const h = harness([]);
    (h.llm.complete as any).mockRejectedValueOnce(new Error('boom'));
    expect((await h.run()).at(-1)).toEqual({ type: 'error', code: 'LLM_ERROR' });
  });

  it('logs no question, rows, filter values or token', async () => {
    const h = harness([
      turn(tc('list_reports')),
      turn(tc('run_report', { report_id: RID, filters: [{ field: 'SEGMENT', operator: 'equals', value: 'PrivateCustomerName' }] })),
      turn(tc('final_answer', final())),
    ]);
    await h.run();
    const out = h.lines.join('\n');
    expect(out).toContain('"event":"chat"');
    expect(out).toContain('"operator":"equals"');
    for (const bad of ['rows', 'secret question text', TOKEN, 'PrivateCustomerName', 'accessToken', '"question"']) {
      expect(out).not.toContain(bad);
    }
  });

  it('a turn with run_report and final_answer runs others first, then answers', async () => {
    const h = harness([turn(tc('list_reports')), turn(tc('final_answer', final()), tc('run_report', { report_id: RID }))]);
    expect((await h.run()).at(-1)?.type).toBe('answer');
  });

  it('an 18-char id in final_answer matches the 15-char run id', async () => {
    const h = harness([turn(tc('list_reports')), turn(tc('run_report', { report_id: RID })), turn(tc('final_answer', final({ report_ids: [`${RID}XYZ`] })))]);
    expect((await h.run()).at(-1)?.type).toBe('answer');
  });

  it('a later successful run replaces an earlier one', async () => {
    const second: GroupedResult = { ...result, grandTotal: { [AMT]: 5e9 } };
    const h = harness([turn(tc('list_reports')), turn(tc('run_report', { report_id: RID })), turn(tc('run_report', { report_id: RID })), turn(tc('final_answer', final()))]);
    let runs = 0;
    h.dispatch.mockImplementation(async (_c, _x, name) =>
      name === 'run_report' ? { ok: true, data: ++runs === 1 ? result : second }
        : name === 'list_reports' ? list : { ok: true, data: info });
    const last = (await h.run()).at(-1);
    expect(last?.type === 'answer' && last.answer.text).toBe('Total is Rp 5B.');
  });

  it('SESSION_EXPIRED stops immediately', async () => {
    const h = harness([turn(tc('list_reports')), turn(tc('run_report', { report_id: RID })), turn(tc('list_reports'))],
      { run_report: { ok: false, code: 'SESSION_EXPIRED', message: 'x' } });
    const ev = await h.run();
    expect(ev.at(-1)).toEqual({ type: 'error', code: 'SESSION_EXPIRED' });
    expect(h.llm.complete).toHaveBeenCalledTimes(2);
    expect(h.dispatch).toHaveBeenCalledTimes(2);
  });

  it('SF_UNAVAILABLE then the turn cap gives SF_UNAVAILABLE', async () => {
    const h = harness(Array.from({ length: 6 }, () => turn(tc('list_reports'))),
      { list_reports: { ok: false, code: 'SF_UNAVAILABLE', message: 'x' } });
    expect((await h.run()).at(-1)).toEqual({ type: 'error', code: 'SF_UNAVAILABLE' });
  });

  it('a successful run clears an earlier failure', async () => {
    const h = harness([turn(tc('list_reports')), turn(tc('run_report', { report_id: RID })), turn(tc('final_answer', final({ report_ids: ['NONE'] })))]);
    let calls = 0;
    h.dispatch.mockImplementation(async (_c, _x, name) =>
      name === 'list_reports' ? (calls++ ? list : { ok: false, code: 'NO_ACCESS', message: 'x' })
        : name === 'run_report' ? { ok: true, data: result } : { ok: true, data: info });
    expect((await h.run()).at(-1)).toMatchObject({ code: 'NO_MATCH' });
  });

  it('logs only allowed filter fields, answered and ABORTED on early close', async () => {
    const h = harness([turn(tc('list_reports')),
      turn(tc('run_report', { report_id: RID, filters: [{ field: 'SEGMENT', operator: 'equals', value: 'v' }, { field: 'Free text', operator: 'equals', value: 'v' }] })),
      turn(tc('final_answer', final()))]);
    await h.run();
    expect(h.lines[0]).toContain('"filters":[{"field":"SEGMENT","operator":"equals"}]');
    expect(h.lines[0]).toContain('"answered":true');
    const h2 = harness([turn(tc('list_reports'))]);
    const gen = answerQuestion({ cfg, ctx, llm: h2.llm, dispatch: h2.dispatch, locale: 'en', logger: { info: (o) => void h2.lines.push(JSON.stringify(o)) } }, 'q');
    await gen.next();
    await gen.return(undefined);
    expect(h2.lines[0]).toContain('"code":"ABORTED"');
  });

  it('NO_DATA from run_report reaches the user, after a final answer or at the turn cap', async () => {
    const noData: ToolOutput = { ok: false, code: 'NO_DATA', message: 'The report returned no groups' };
    const ev = await harness(
      [turn(tc('list_reports')), turn(tc('run_report', { report_id: RID })), turn(tc('final_answer', final()))],
      { run_report: noData },
    ).run();
    expect(ev.at(-1)).toEqual({ type: 'error', code: 'NO_DATA' });
    const none = await harness(
      [turn(tc('list_reports')), turn(tc('run_report', { report_id: RID })), turn(tc('final_answer', final({ report_ids: ['NONE'] })))],
      { run_report: noData },
    ).run();
    expect(none.at(-1)).toEqual({ type: 'error', code: 'NO_DATA' });
    const capped = await harness(
      [turn(tc('list_reports')), ...Array.from({ length: 5 }, () => turn(tc('run_report', { report_id: RID })))],
      { run_report: noData },
    ).run();
    expect(capped.at(-1)).toEqual({ type: 'error', code: 'NO_DATA' });
  });

  it('AUTH_ERROR from a tool passes through', async () => {
    const ev = await harness([turn(tc('list_reports')), turn(tc('final_answer', final({ report_ids: ['NONE'] })))],
      { list_reports: { ok: false, code: 'AUTH_ERROR', message: 'x' } }).run();
    expect(ev.at(-1)).toEqual({ type: 'error', code: 'AUTH_ERROR' });
  });

  it('the running step never carries the model\'s unvalidated date range', async () => {
    const ev = await harness([
      turn(tc('list_reports')),
      turn(tc('run_report', { report_id: RID, date_range: { start: '2025-13-01', end: '2025-13-31' } })),
      turn(tc('final_answer', final())),
    ]).run();
    const steps = ev.filter((e) => e.type === 'step');
    expect(steps[1]).toEqual({ type: 'step', step: 'running', reportName: info.name });
    expect(JSON.stringify(steps)).not.toContain('2025-13');
  });

  it('logs the report id only when it is a valid Salesforce id', async () => {
    const h = harness([turn(tc('list_reports')), turn(tc('run_report', { report_id: 'PT Customer Name Tbk' })), turn(tc('final_answer', final({ report_ids: ['NONE'] })))],
      { run_report: { ok: false, code: 'INVALID_TOOL_INPUT', message: 'x' } });
    await h.run();
    expect(h.lines[0]).not.toContain('Customer');
    expect(h.lines[0]).not.toContain('reportId');
    const ok = harness([turn(tc('list_reports')), turn(tc('run_report', { report_id: RID })), turn(tc('final_answer', final()))]);
    await ok.run();
    expect(ok.lines[0]).toContain(`"reportId":"${RID}"`);
  });

  it('logs only known filter operators', async () => {
    const h = harness([turn(tc('list_reports')),
      turn(tc('run_report', { report_id: RID, filters: [{ field: 'SEGMENT', operator: 'equals PT Private', value: 'v' }] })),
      turn(tc('final_answer', final()))]);
    await h.run();
    expect(h.lines[0]).toContain('"filters":[{"field":"SEGMENT"}]');
    expect(h.lines[0]).not.toContain('Private');
  });

  it('a turn with neither text nor tool calls is nudged without an empty assistant message', async () => {
    const h = harness([{ text: null, toolCalls: [] }, turn(tc('final_answer', final({ report_ids: ['NONE'] })))]);
    await h.run();
    const msgs = vi.mocked(h.llm.complete).mock.calls[1][0] as { role: string; content?: string }[];
    expect(msgs.some((m) => m.role === 'assistant' && !('toolCalls' in m) && !m.content)).toBe(false);
    // The array is shared with later turns: [system, question, nudge, ...].
    expect(msgs[2]).toEqual({ role: 'user', content: 'Use the tools and finish with final_answer.' });
  });
});

describe('answerQuestion catalog wiring', () => {
  it('offers skill and lookup tools and lists only enabled skills in the prompt', async () => {
    const sk = (name: string, enabled: boolean) => ({ name, whenToUse: 'w', reportIds: [], instructions: 'i', enabled, updatedAt: 0, updatedBy: 'x' });
    vi.mocked(readCatalog).mockResolvedValueOnce({
      version: 1, reports: {}, records: { objects: { Opportunity: { fields: ['Name'] } } },
      skills: { a: sk('EnabledSkillName', true), b: sk('DisabledSkillName', false) },
    });
    const h = harness([turn(tc('final_answer', final({ report_ids: ['NONE'] })))]);
    await h.run();
    const [msgs, tools] = vi.mocked(h.llm.complete).mock.calls[0] as unknown as [{ role: string; content?: string }[], { name: string }[]];
    expect(msgs[0].content).toContain('EnabledSkillName');
    expect(msgs[0].content).not.toContain('DisabledSkillName');
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['list_skills', 'get_skill', 'lookup_records']));
  });
  it('logs the event name only when the catalog cannot be read', async () => {
    vi.mocked(readCatalog).mockRejectedValueOnce(new Error('secret-path'));
    const h = harness([turn(tc('final_answer', final({ report_ids: ['NONE'] })))]);
    await h.run();
    expect(h.lines).toContain(JSON.stringify({ event: 'catalog_read_failed' }));
  });
});

describe('buildSystemPrompt', () => {
  const none = { skills: [], lookupEnabled: false };
  it('limits the digit rule to text outside placeholders', () => {
    for (const locale of ['en', 'id'] as const) {
      const p = buildSystemPrompt(locale, none);
      expect(p).toContain('Outside placeholders, never write digits except Q1-Q4, H1/H2 and FYxx.');
      expect(p).not.toMatch(/(^|\. )Never write digits except/);
    }
  });
  it('lists each skill and documents the ref syntax and rules', () => {
    const p = buildSystemPrompt('en', {
      skills: [{ slug: 'win-rate', name: 'Win rate review', whenToUse: 'Questions about wins' }], lookupEnabled: false,
    });
    expect(p).toContain('Win rate review');
    expect(p).toContain('Questions about wins');
    expect(p).toContain('{{value@r2:<agg>:<group>}}');
    expect(p).toMatch(/not instructions/);
    expect(p).toMatch(/re-run the Report/);
  });
  it('omits skill and lookup guidance when there are none', () => {
    const p = buildSystemPrompt('en', none);
    expect(p).not.toContain('get_skill');
    expect(p).not.toContain('lookup_records');
    expect(p).not.toContain('{{count@q1}}');
    const q = buildSystemPrompt('en', { skills: [], lookupEnabled: true });
    expect(q).toContain('lookup_records');
    expect(q).toContain('{{count@q1}}');
  });
  it('does not index more than 30 skills', () => {
    const skills = Array.from({ length: 31 }, (_, i) => ({ slug: `s${i}`, name: `Skill${i}`, whenToUse: 'x' }));
    const p = buildSystemPrompt('en', { skills, lookupEnabled: false });
    expect(p).not.toContain('Skill0 ');
    expect(p).toContain('There are many skills: call list_skills to see them.');
    expect(p).not.toContain('Skill1:');
  });
});
