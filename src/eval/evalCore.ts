import type { ChatEvent, ContextTurn } from '@/server/orchestrator';
import type { dispatchTool } from '@/server/tools/tools';

export type EvalCase = {
  question: string;
  locale: 'en' | 'id';
  expectReport?: string;
  expectLiteral?: string;
  expectNoMatch?: boolean;
  /** Comparison: every named Report must appear among the answer's sources (with expectLiteral, every run uses it). */
  expectReports?: string[];
  /** Earlier turns of the chat, passed to the orchestrator as context. */
  context?: ContextTurn[];
  /** The model must open a skill (get_skill) and still reach an answer. Skipped when no skill is enabled. */
  expectSkill?: boolean;
  /** The model must call lookup_records and the answer must carry a record table. Skipped when no record objects are configured. */
  expectLookup?: boolean;
};
/** What the environment (the catalog) offers; cases that need more are skipped, not failed. */
export type Available = { skills: boolean; records: boolean };
export type Observed = {
  /** run_report calls the model made, in order. */
  runs: { reportId: string; literal?: string }[];
  /** Final event of the stream. */
  last: ChatEvent | undefined;
  /** Names of the tools the model called (never their inputs), in order. */
  tools?: string[];
};
export type Chosen = { reportName?: string; literal?: string; reportNames?: string[]; literals?: (string | undefined)[] };
export type Score = { pass: boolean; reason: string };

export const PASS_THRESHOLD = 0.8;

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** Report names and date literals the run actually produced (one per source); never any report data. */
export function chosenOf(o: Observed): Chosen {
  if (o.last?.type !== 'answer') return {};
  const sources = o.last.answer.sources;
  const literals = sources.map((src) =>
    [...o.runs].reverse().find((r) => r.reportId.slice(0, 15) === src.reportId.slice(0, 15))?.literal);
  return {
    reportName: sources[0]?.reportName,
    literal: literals[0],
    ...(sources.length > 1 ? { reportNames: sources.map((x) => x.reportName), literals } : {}),
  };
}

export function scoreCase(c: EvalCase, o: Observed): Score {
  if (c.expectNoMatch) {
    if (o.runs.length > 0) return { pass: false, reason: 'ran a report but none should match' };
    if (o.last?.type === 'error' && o.last.code === 'NO_MATCH') return { pass: true, reason: 'NO_MATCH' };
    // Since clarifying questions, "this isn't in the Reports" is told to the user as a not_available clarify.
    if (o.last?.type === 'clarify' && o.last.reason === 'not_available') return { pass: true, reason: 'not_available' };
    return { pass: false, reason: `expected NO_MATCH, got ${o.last?.type === 'error' ? o.last.code : o.last?.type ?? 'nothing'}` };
  }
  if (o.last?.type !== 'answer') {
    return { pass: false, reason: `no answer (${o.last?.type === 'error' ? o.last.code : 'nothing'})` };
  }
  const ch = chosenOf(o);
  if (c.expectReports) {
    const names = o.last.answer.sources.map((x) => x.reportName);
    if (c.expectReports.some((n) => !names.includes(n))) return { pass: false, reason: 'missing report' };
    if (c.expectLiteral && (ch.literals ?? [ch.literal]).some((l) => l !== c.expectLiteral)) return { pass: false, reason: 'wrong date literal' };
  }
  if (c.expectReport) {
    if (ch.reportName !== c.expectReport) return { pass: false, reason: 'wrong report' };
    // The analysis may run the same Report for a second period to compare: the asked period must be one of its runs.
    const ids = o.last.answer.sources.filter((x) => x.reportName === c.expectReport).map((x) => x.reportId.slice(0, 15));
    const lits = o.runs.filter((r) => ids.includes(r.reportId.slice(0, 15))).map((r) => r.literal);
    if (c.expectLiteral && !lits.includes(c.expectLiteral)) return { pass: false, reason: 'wrong date literal' };
  }
  if (c.expectSkill && !o.tools?.includes('get_skill')) return { pass: false, reason: 'skill not used' };
  if (c.expectLookup) {
    if (!o.tools?.includes('lookup_records')) return { pass: false, reason: 'no lookup' };
    if (o.last.answer.records.length === 0) return { pass: false, reason: 'no record table' };
  }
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
  context?: EvalCase['context'],
): Promise<Observed> {
  const runs: Observed['runs'] = [];
  const tools: string[] = [];
  const dispatch: typeof dispatchTool = async (cfg, ctx, name, input) => {
    tools.push(name);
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
  for await (const e of answer({ ...deps, dispatch, locale, ...(context ? { context } : {}) }, question)) last = e;
  return { runs, last, tools };
}

export type CaseResult = { c: EvalCase; chosen: Chosen; score: Score; skipped?: boolean };

/** Why a case cannot run in this environment, or null. */
export const skipReason = (c: EvalCase, a: Available): string | null =>
  c.expectSkill && !a.skills ? 'no enabled skill in the catalog'
    : c.expectLookup && !a.records ? 'no record objects configured'
      : null;

/** Skipped cases are reported but left out of the accuracy. */
export async function runCases(
  cases: EvalCase[],
  answer: Parameters<typeof observe>[0],
  deps: RunDeps,
  onResult?: (r: CaseResult) => void,
  available: Available = { skills: true, records: true },
): Promise<{ results: CaseResult[]; accuracy: number }> {
  const results: CaseResult[] = [];
  for (const c of cases) {
    const why = skipReason(c, available);
    let r: CaseResult;
    if (why) {
      r = { c, chosen: {}, score: { pass: false, reason: `skipped: ${why}` }, skipped: true };
    } else {
      const o = await observe(answer, deps, c.question, c.locale, c.context);
      r = { c, chosen: chosenOf(o), score: scoreCase(c, o) };
    }
    results.push(r);
    onResult?.(r);
  }
  return { results, accuracy: accuracy(results.filter((r) => !r.skipped).map((r) => r.score)) };
}
