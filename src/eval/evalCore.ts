import type { ChatEvent } from '@/server/orchestrator';
import type { dispatchTool } from '@/server/tools/tools';

export type EvalCase = {
  question: string;
  locale: 'en' | 'id';
  expectReport?: string;
  expectLiteral?: string;
  expectNoMatch?: boolean;
};
export type Observed = {
  /** run_report calls the model made, in order. */
  runs: { reportId: string; literal?: string }[];
  /** Final event of the stream. */
  last: ChatEvent | undefined;
};
export type Chosen = { reportName?: string; literal?: string };
export type Score = { pass: boolean; reason: string };

export const PASS_THRESHOLD = 0.8;

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** Report name and date literal the run actually produced; never any report data. */
export function chosenOf(o: Observed): Chosen {
  if (o.last?.type !== 'answer') return {};
  const src = o.last.answer.sources[0];
  const run = [...o.runs].reverse().find((r) => r.reportId.slice(0, 15) === src.reportId.slice(0, 15));
  return { reportName: src.reportName, literal: run?.literal };
}

export function scoreCase(c: EvalCase, o: Observed): Score {
  if (c.expectNoMatch) {
    if (o.runs.length > 0) return { pass: false, reason: 'ran a report but none should match' };
    if (o.last?.type === 'error' && o.last.code === 'NO_MATCH') return { pass: true, reason: 'NO_MATCH' };
    return { pass: false, reason: `expected NO_MATCH, got ${o.last?.type === 'error' ? o.last.code : o.last?.type ?? 'nothing'}` };
  }
  if (o.last?.type !== 'answer') {
    return { pass: false, reason: `no answer (${o.last?.type === 'error' ? o.last.code : 'nothing'})` };
  }
  const ch = chosenOf(o);
  if (ch.reportName !== c.expectReport) return { pass: false, reason: 'wrong report' };
  if (c.expectLiteral && ch.literal !== c.expectLiteral) return { pass: false, reason: 'wrong date literal' };
  return { pass: true, reason: 'ok' };
}

export const accuracy = (scores: Score[]): number => (scores.length ? scores.filter((s) => s.pass).length / scores.length : 0);
export const meetsThreshold = (acc: number): boolean => acc >= PASS_THRESHOLD;

type RunDeps = Omit<Parameters<typeof import('@/server/orchestrator').answerQuestion>[0], 'dispatch'> & {
  dispatch: typeof dispatchTool;
};

/** Runs one case through the real orchestrator, recording run_report arguments via a dispatch wrapper. */
export async function observe(
  answer: (deps: RunDeps, q: string) => AsyncGenerator<ChatEvent>,
  deps: RunDeps,
  question: string,
  locale: 'en' | 'id' = deps.locale,
): Promise<Observed> {
  const runs: Observed['runs'] = [];
  const dispatch: typeof dispatchTool = async (cfg, ctx, name, input) => {
    if (name === 'run_report') {
      const dr = rec(rec(input).date_range);
      runs.push({
        reportId: String(rec(input).report_id ?? ''),
        literal: typeof dr.literal === 'string' ? dr.literal : undefined,
      });
    }
    return deps.dispatch(cfg, ctx, name, input);
  };
  let last: ChatEvent | undefined;
  for await (const e of answer({ ...deps, dispatch, locale }, question)) last = e;
  return { runs, last };
}

export type CaseResult = { c: EvalCase; chosen: Chosen; score: Score };

export async function runCases(
  cases: EvalCase[],
  answer: Parameters<typeof observe>[0],
  deps: RunDeps,
  onResult?: (r: CaseResult) => void,
): Promise<{ results: CaseResult[]; accuracy: number }> {
  const results: CaseResult[] = [];
  for (const c of cases) {
    const o = await observe(answer, deps, c.question, c.locale);
    const r = { c, chosen: chosenOf(o), score: scoreCase(c, o) };
    results.push(r);
    onResult?.(r);
  }
  return { results, accuracy: accuracy(results.map((r) => r.score)) };
}
