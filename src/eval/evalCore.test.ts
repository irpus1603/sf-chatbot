import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import type { LlmProvider } from '@/server/llm';
import type { ChatEvent } from '@/server/orchestrator';
import { answerQuestion } from '@/server/orchestrator';
import type { ToolOutput } from '@/server/tools/tools';
import type { GroupedResult, ReportInfo, UserCtx } from '@/server/types';
import { accuracy, meetsThreshold, observe, runCases, scoreCase, type EvalCase, type Observed } from './evalCore';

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

const RID2 = '00OBBBBBBBBBBBB';
const multi = (lits: [string, string]): Observed => ({
  runs: [{ reportId: RID, literal: lits[0] }, { reportId: RID2, literal: lits[1] }],
  last: { type: 'answer', answer: { sources: [
    { reportId: RID, reportName: 'Revenue per Service' }, { reportId: RID2, reportName: 'Revenue by Product' },
  ], records: [] } as never },
});
const withRecords = (n: number, tools: string[]): Observed => ({
  runs: [], tools, last: { type: 'answer', answer: { sources: [], records: Array.from({ length: n }, () => ({})) } as never },
});

describe('scoreCase with clarify and analysis comparisons', () => {
  it('expectNoMatch also passes on a not_available clarify with no run', () => {
    const nm: EvalCase = { question: 'q', locale: 'en', expectNoMatch: true };
    const cl = (reason: string): Observed => ({ runs: [], last: { type: 'clarify', reason, question: 'x', choices: [] } as never });
    expect(scoreCase(nm, cl('not_available')).pass).toBe(true);
    expect(scoreCase(nm, cl('ambiguous')).pass).toBe(false);
    expect(scoreCase(nm, { ...cl('not_available'), runs: [{ reportId: RID }] }).pass).toBe(false);
  });
  it('expectReport passes when the expected period is among the runs of that Report (comparison for analysis)', () => {
    const two: Observed = {
      runs: [{ reportId: RID, literal: 'THIS_FISCAL_QUARTER' }, { reportId: RID, literal: 'LAST_FISCAL_QUARTER' }],
      last: { type: 'answer', answer: { sources: [
        { reportId: RID, reportName: 'Revenue per Service' }, { reportId: RID, reportName: 'Revenue per Service' },
      ], records: [] } as never },
    };
    expect(scoreCase({ ...c, expectLiteral: 'LAST_FISCAL_QUARTER' }, two).pass).toBe(true);
    expect(scoreCase({ ...c, expectLiteral: 'THIS_FISCAL_QUARTER' }, two).pass).toBe(true);
    expect(scoreCase({ ...c, expectLiteral: 'THIS_FISCAL_YEAR' }, two)).toMatchObject({ pass: false, reason: 'wrong date literal' });
  });
});

describe('scoreCase v2 cases', () => {
  const cmp: EvalCase = { question: 'q', locale: 'en', expectReports: ['Revenue per Service', 'Revenue by Product'], expectLiteral: 'THIS_FISCAL_YEAR' };
  it('comparison needs every Report and the literal on every run', () => {
    expect(scoreCase(cmp, multi(['THIS_FISCAL_YEAR', 'THIS_FISCAL_YEAR'])).pass).toBe(true);
    expect(scoreCase(cmp, multi(['THIS_FISCAL_YEAR', 'THIS_YEAR']))).toMatchObject({ pass: false, reason: 'wrong date literal' });
    expect(scoreCase(cmp, obs('Revenue per Service', 'THIS_FISCAL_YEAR'))).toMatchObject({ pass: false, reason: 'missing report' });
  });
  it('skill case needs get_skill and an answer', () => {
    const k: EvalCase = { question: 'q', locale: 'en', expectSkill: true };
    expect(scoreCase(k, { ...obs('Revenue per Service'), tools: ['list_reports', 'get_skill'] }).pass).toBe(true);
    expect(scoreCase(k, { ...obs('Revenue per Service'), tools: ['list_reports'] })).toMatchObject({ pass: false, reason: 'skill not used' });
  });
  it('lookup case needs lookup_records and a record table', () => {
    const l: EvalCase = { question: 'q', locale: 'en', expectLookup: true };
    expect(scoreCase(l, withRecords(1, ['lookup_records'])).pass).toBe(true);
    expect(scoreCase(l, withRecords(0, ['lookup_records']))).toMatchObject({ reason: 'no record table' });
    expect(scoreCase(l, withRecords(1, []))).toMatchObject({ reason: 'no lookup' });
  });
  it('a follow-up passes its context to the orchestrator; skipped cases are left out of accuracy', async () => {
    const seen: unknown[] = [];
    const answer = async function* (d: { context?: unknown }) { seen.push(d.context); yield { type: 'error', code: 'NO_MATCH' } as ChatEvent; };
    const ctx = [{ question: 'a', reports: [], periods: [], filters: [], lookups: [] }];
    const deps = { cfg: {} as Config, ctx: { userId: 'u', instanceUrl: '', accessToken: '' }, llm: {} as LlmProvider, dispatch: vi.fn(), locale: 'en' as const };
    expect((await observe(answer as never, deps, 'q', 'en', ctx)).tools).toEqual([]);
    expect(seen).toEqual([ctx]);
    const cases: EvalCase[] = [
      { question: 'n', locale: 'en', expectNoMatch: true },
      { question: 's', locale: 'en', expectSkill: true },
      { question: 'l', locale: 'en', expectLookup: true },
    ];
    const r = await runCases(cases, answer as never, deps, undefined, { skills: false, records: false });
    expect(r.results.map((x) => !!x.skipped)).toEqual([false, true, true]);
    expect(r.accuracy).toBe(1);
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

describe('v2 test set file', () => {
  const cases = JSON.parse(readFileSync('evals/v2-questions.json', 'utf8')) as EvalCase[];
  it('has comparison, follow-up, skill and lookup cases', () => {
    expect(cases.some((x) => (x.expectReports?.length ?? 0) >= 2)).toBe(true);
    expect(cases.some((x) => x.context && x.context.length > 0)).toBe(true);
    expect(cases.some((x) => x.expectSkill)).toBe(true);
    expect(cases.some((x) => x.expectLookup)).toBe(true);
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
