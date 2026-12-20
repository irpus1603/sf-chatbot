import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import type { LlmProvider } from '@/server/llm';
import type { ChatEvent } from '@/server/orchestrator';
import { answerQuestion } from '@/server/orchestrator';
import type { ToolOutput } from '@/server/tools/tools';
import type { GroupedResult, ReportInfo, UserCtx } from '@/server/types';
import { accuracy, meetsThreshold, runCases, scoreCase, type EvalCase, type Observed } from './evalCore';

const RID = '00OAAAAAAAAAAAA';
const answerEvent = (name: string): ChatEvent => ({
  type: 'answer',
  answer: { sources: [{ reportId: RID, reportName: name, url: '', period: '', filters: [], fetchedAt: '' }] } as never,
});
const obs = (name: string, literal?: string): Observed => ({ runs: [{ reportId: RID, literal }], last: answerEvent(name) });
const c: EvalCase = { question: 'q', locale: 'en', expectReport: 'Revenue per Service', expectLiteral: 'THIS_FISCAL_QUARTER' };

describe('scoreCase', () => {
  it('passes on correct report and literal', () => {
    expect(scoreCase(c, obs('Revenue per Service', 'THIS_FISCAL_QUARTER')).pass).toBe(true);
  });
  it('fails on wrong report', () => {
    expect(scoreCase(c, obs('Revenue by Product', 'THIS_FISCAL_QUARTER'))).toMatchObject({ pass: false, reason: 'wrong report' });
  });
  it('fails on wrong literal when expectLiteral is set, ignores literal otherwise', () => {
    expect(scoreCase(c, obs('Revenue per Service', 'THIS_YEAR'))).toMatchObject({ pass: false, reason: 'wrong date literal' });
    expect(scoreCase({ question: 'q', locale: 'en', expectReport: 'Revenue per Service' }, obs('Revenue per Service', 'THIS_YEAR')).pass).toBe(true);
  });
  it('fails when the run ended in an error', () => {
    expect(scoreCase(c, { runs: [], last: { type: 'error', code: 'LLM_ERROR' } }).pass).toBe(false);
  });
  it('expectNoMatch passes only on NO_MATCH with no run_report', () => {
    const nm: EvalCase = { question: 'q', locale: 'en', expectNoMatch: true };
    expect(scoreCase(nm, { runs: [], last: { type: 'error', code: 'NO_MATCH' } }).pass).toBe(true);
    expect(scoreCase(nm, { runs: [{ reportId: RID }], last: { type: 'error', code: 'NO_MATCH' } }).pass).toBe(false);
    expect(scoreCase(nm, { runs: [], last: { type: 'error', code: 'LLM_ERROR' } }).pass).toBe(false);
    expect(scoreCase(nm, obs('Revenue per Service', 'THIS_YEAR')).pass).toBe(false);
  });
});

describe('accuracy threshold', () => {
  it('is 80% inclusive', () => {
    const s = (n: number, total: number) => accuracy(Array.from({ length: total }, (_, i) => ({ pass: i < n, reason: '' })));
    expect(meetsThreshold(s(12, 15))).toBe(true);
    expect(meetsThreshold(s(11, 15))).toBe(false);
    expect(meetsThreshold(accuracy([]))).toBe(false);
  });
});

describe('test set file', () => {
  const cases = JSON.parse(readFileSync('evals/leadership-questions.json', 'utf8')) as EvalCase[];
  it('has 15 questions, at least 2 expectNoMatch, and valid literals', () => {
    expect(cases).toHaveLength(15);
    expect(cases.filter((x) => x.locale === 'en')).toHaveLength(8);
    expect(cases.filter((x) => x.locale === 'id')).toHaveLength(7);
    expect(cases.filter((x) => x.expectNoMatch).length).toBeGreaterThanOrEqual(2);
    const lits = ['THIS_FISCAL_QUARTER', 'LAST_FISCAL_QUARTER', 'NEXT_FISCAL_QUARTER', 'THIS_FISCAL_YEAR', 'LAST_FISCAL_YEAR',
      'THIS_QUARTER', 'LAST_QUARTER', 'THIS_YEAR', 'LAST_YEAR', 'THIS_MONTH', 'LAST_MONTH'];
    for (const x of cases) if (x.expectLiteral) expect(lits).toContain(x.expectLiteral);
  });
});

describe('runCases wiring (fake llm and dispatch)', () => {
  const info = {
    id: RID, name: 'Revenue per Service', description: '', folder: 'F', format: 'SUMMARY', supported: true, notes: '', added: false,
    groupings: [{ field: 'G', label: 'G', level: 0, axis: 'down' }],
    aggregates: [{ key: 's!A', label: 'A', dataType: 'currency', uniqueCount: false }],
    dateFilter: null, filterableFields: [], url: 'https://x.example/r',
  } as ReportInfo;
  const result: GroupedResult = {
    reportId: RID, reportName: info.name, url: info.url, fetchedAt: '2026-12-19T00:00:00Z',
    rows: [{ groups: [{ field: 'G', label: 'G', value: 'x' }], values: { 's!A': 1 } }],
    subtotals: [], grandTotal: { 's!A': 1 }, effective: { dateRange: 'q', filters: [] },
  };
  const outs: Record<string, ToolOutput> = {
    list_reports: { ok: true, data: [{ id: RID, name: info.name }] },
    describe_report: { ok: true, data: info },
    run_report: { ok: true, data: result },
  };

  it('scores a pass and a no-match case end to end', async () => {
    let n = 0;
    const script: Record<string, { name: string; input: unknown }[][]> = {
      ans: [
        [{ name: 'list_reports', input: {} }],
        [{ name: 'run_report', input: { report_id: RID, date_range: { literal: 'THIS_FISCAL_QUARTER' } } }],
        [{ name: 'final_answer', input: {
          report_ids: [RID], text: 'Total {{total:s!A}}', headline_aggregate: 's!A',
          chart: { type: 'bar', group_level: 0, aggregates: ['s!A'], sort: 'desc' },
        } }],
      ],
      none: [
        [{ name: 'list_reports', input: {} }],
        [{ name: 'final_answer', input: {
          report_ids: ['NONE'], text: 'x', headline_aggregate: 's!A',
          chart: { type: 'bar', group_level: 0, aggregates: ['s!A'], sort: 'desc' },
        } }],
      ],
    };
    const queue: typeof script[string] = [];
    const llm: LlmProvider = {
      complete: vi.fn(async (msgs) => {
        if (msgs.length === 2) locales.push((msgs[0] as { content: string }).content.includes('Bahasa Indonesia') ? 'id' : 'en');
        if (msgs.length === 2) {
          const q = (msgs[1] as { content: string }).content;
          queue.splice(0, queue.length, ...(q.startsWith('NONE') ? script.none : script.ans));
        }
        const step = queue.shift() ?? [];
        return { text: null, toolCalls: step.map((s) => ({ id: `c${n++}`, ...s })) };
      }),
    };
    const locales: string[] = [];
    const dispatch = vi.fn(async (_c: Config, _x: UserCtx, name: string) => outs[name]);
    const cases: EvalCase[] = [
      { question: 'ANS', locale: 'id', expectReport: 'Revenue per Service', expectLiteral: 'THIS_FISCAL_QUARTER' },
      { question: 'NONE', locale: 'en', expectNoMatch: true },
      { question: 'ANS again', locale: 'en', expectReport: 'Revenue by Product' },
    ];
    const seen: string[] = [];
    const { results, accuracy: acc } = await runCases(
      cases, answerQuestion,
      { cfg: { currency: 'IDR' } as Config, ctx: { userId: 'u', instanceUrl: 'https://x.example', accessToken: 't' }, llm, dispatch, locale: 'en', logger: { info: () => {} } },
      (r) => seen.push(r.c.question),
    );
    expect(results.map((r) => r.score.pass)).toEqual([true, true, false]);
    expect(results[0].chosen).toEqual({ reportName: 'Revenue per Service', literal: 'THIS_FISCAL_QUARTER' });
    expect(acc).toBeCloseTo(2 / 3);
    expect(seen).toHaveLength(3);
    expect(locales).toEqual(['id', 'en', 'en']);
  });
});
