import { describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import type { LlmProvider, LlmTurn } from '@/server/llm';
import type { ToolOutput } from '@/server/tools/tools';
import type { GroupedResult, ReportInfo, UserCtx } from '@/server/types';
import { answerQuestion, type ChatEvent } from './orchestrator';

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
};
const result: GroupedResult = {
  reportId: RID, reportName: info.name, url: info.url, fetchedAt: '2026-12-19T01:00:00Z',
  rows: [{ groups: [{ field: 'SEGMENT', label: 'Segment', value: 'Cloud' }], values: { [AMT]: 2e9 } }],
  subtotals: [], grandTotal: { [AMT]: 2e9 }, effective: { dateRange: 'This Fiscal Quarter', filters: [] },
};
const names = ['A', 'B', 'C', 'D'];
const list: ToolOutput = { ok: true, data: [{ id: RID, name: info.name }, ...names.map((n, i) => ({ id: `ID${i}`, name: n }))] };
const final = (over: Record<string, unknown> = {}) => ({
  report_id: RID, text: 'Total is {{total:s!CDF1}}.', headline_aggregate: AMT,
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
    expect(ev[1]).toEqual({ type: 'step', step: 'running', reportName: info.name, period: 'THIS_YEAR' });
    expect(ev[2].type === 'answer' && ev[2].answer.text).toBe('Total is Rp 2B.');
  });

  it('NONE gives NO_MATCH with at most 3 closest', async () => {
    const ev = await harness([turn(tc('list_reports')), turn(tc('final_answer', final({ report_id: 'NONE' })))]).run();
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
      turn(tc('final_answer', { report_id: RID })), turn(tc('final_answer', final())),
    ]);
    const ev = await h.run();
    expect(ev.at(-1)?.type).toBe('answer');
    const msgs = (h.llm.complete as any).mock.calls.at(-1)[0];
    expect(JSON.stringify(msgs)).toContain('final_answer did not match the schema');
  });

  it('plain-text turn is nudged', async () => {
    const h = harness([{ text: 'hello', toolCalls: [] }, turn(tc('final_answer', final({ report_id: 'NONE' })))]);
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
});
