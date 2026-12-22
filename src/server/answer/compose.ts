import { z } from 'zod';
import { formatValue, periodLabel } from '@/lib/format';
import type { GroupedResult, GroupedRow, ReportInfo } from '@/server/types';
import type { LookupResult } from '@/server/sf/records';

// What the LLM submits via the final_answer tool.
export type FinalAnswerInput = {
  report_ids: string[];
  // may contain {{total[@rN]:<aggKey>}}, {{value[@rN]:<aggKey>:<groupValue>}}, {{share[@rN]:<aggKey>:<groupValue>}},
  // {{period[@rN]}} and {{count@qN}}; no @rN means the first run. Analysis placeholders (also allowed here):
  // {{diff@rA,rB:<agg>[:<group>]}}, {{change@rA,rB:<agg>[:<group>]}}, {{gap[@rN]:<agg>:<groupA>|<groupB>}},
  // {{avg[@rN]:<agg>}}, {{rank[@rN]:<agg>:<group>}}, {{topshare[@rN]:<agg>:<K>}}, {{groups[@rN]}}
  text: string;
  // Optional add-on under the answer; same placeholder and digit rules as text.
  analysis?: { insights: string[]; worth_checking?: string };
  headline_aggregate: string;
  headline_ref?: string;
  chart: { type: 'bar' | 'line' | 'pie' | 'table'; group_level: number; aggregates: string[]; sort: 'desc' | 'asc' | 'report'; top_n?: number; ref?: string } | null;
  records?: string[];
  // Optional chart of one record table: one bar per row, from a label column and a number column.
  record_chart?: { ref: string; label_column: string; value_column: string; type: 'bar' | 'pie'; top_n?: number };
};

export type Run = { ref: string; result: GroupedResult; info: ReportInfo };
// note and kind come from agent setup tables: object_map (relationships) or setup (automation lists and details).
export type Lookup = { ref: string; result: LookupResult; note?: string; kind?: 'object_map' | 'setup' | 'journey' };

export { formatValue, periodLabel };

type Locale = 'en' | 'id';
type Note = 'chart_fallback' | 'text_fallback';

/** Relationship diagram from the agent's object map: objects as nodes, links as edges. */
export type Diagram = {
  nodes: { id: string; label: string; center?: true }[];
  edges: { from: string; to: string; label: string; kind: 'lookup' | 'master-detail' }[];
};

/** Approval journey from the agent's approval_journey tool (mirrors agent/approvalJourney.ts; the chat never imports agent/). */
export type Journey = {
  process: string;
  status: 'Approved' | 'Rejected' | 'Pending' | 'Removed';
  plannedKnown: boolean;
  steps: { name: string; status: 'done' | 'rejected' | 'pending' | 'removed' | 'skipped' | 'not_reached'; actors: string[]; date: string | null; waitingDays: number | null; conditional: boolean }[];
  /** attempt: null when older runs were not read, so no number is known (listed newest first). */
  earlier: { attempt: number | null; status: string; endedAt: string | null; endedStep: string | null }[];
};

export type Answer = {
  text: string;
  headline: { label: string; value: number | null; formatted: string };
  chart: { type: 'bar' | 'line' | 'pie'; categories: string[]; series: { key: string; name: string; data: (number | null)[] }[]; unit: 'currency' | 'number' } | null;
  table: { columns: string[]; rows: (string | number | null)[][] };
  sources: { reportId: string; reportName: string; url: string; period: string; filters: string[]; fetchedAt: string }[];
  /** idColumn: the column whose cells identify rows in the chat context; -1 = none (setup tables). note: shown under the title. */
  records: { ref: string; title: string; columns: string[]; rows: (string | number | null)[][]; idColumn?: number; note?: string }[];
  followUps: { label: string; question: string }[];
  notes: Note[];
  /** Add-on insights, every figure filled by code from the same runs; absent when none survive. */
  analysis?: { insights: string[]; worthChecking?: string };
  /** The Salesforce agent's answer texts, in call order, that passed the number-leak check. */
  recordNotes?: string[];
  /** Set when `chart` was built from record rows (not a Report): how many rows are charted. */
  chartFrom?: { records: number };
  /** Object relationships from the agent's object_map; shown above the record tables, never sent to the AI. */
  diagram?: Diagram;
  /** Approval journey of one record; shown above its table, never sent to the AI or kept in the follow-up context. */
  journey?: Journey;
};
/** Filled in by composeAnswer for the log (counts only, never text). */
export type ComposeStats = { analysisDropped: number };

const finalAnswerSchema = (maxRecords: number) => z.strictObject({
  // [] = an answer from records only (the orchestrator then requires at least one records ref).
  report_ids: z.array(z.string()).min(0).max(3),
  text: z.string().max(2000),
  headline_aggregate: z.string(),
  headline_ref: z.string().optional(),
  chart: z.strictObject({
    type: z.enum(['bar', 'line', 'pie', 'table']),
    group_level: z.number().int().min(0),
    aggregates: z.array(z.string()).min(1).max(5),
    sort: z.enum(['desc', 'asc', 'report']),
    top_n: z.number().int().min(1).max(50).optional(),
    ref: z.string().optional(),
  }).nullable(),
  records: z.array(z.string()).max(maxRecords).optional(),
  record_chart: z.strictObject({
    ref: z.string(),
    label_column: z.string(),
    value_column: z.string(),
    type: z.enum(['bar', 'pie']),
    top_n: z.number().int().min(1).max(20).optional(),
  }).optional(),
  analysis: z.strictObject({
    insights: z.array(z.string().max(300)).max(4),
    worth_checking: z.string().max(200).optional(),
  }).optional(),
});

const SCHEMAS = new Map<number, ReturnType<typeof finalAnswerSchema>>();
/** maxRecords: record tables allowed in one answer (3; 4 for technical users). */
export function parseFinalAnswer(input: unknown, maxRecords = 3): FinalAnswerInput | null {
  if (!SCHEMAS.has(maxRecords)) SCHEMAS.set(maxRecords, finalAnswerSchema(maxRecords));
  const r = SCHEMAS.get(maxRecords)!.safeParse(input);
  return r.success ? (r.data as FinalAnswerInput) : null;
}

// Follow-up questions are self-contained (Report name + explicit period): the orchestrator is
// stateless and the client sends only the question.
const STRINGS = {
  en: {
    recordsFallback: 'Here are the Salesforce records found.',
    fallback: (report: string, period: string) => `Here are the results from ${report} for ${period}.`,
    previous: (report: string, prev: string) => ({ label: `Same for ${prev}`, question: `Show ${report} for ${prev}.` }),
    drill: (report: string, period: string | null, g: string) =>
      ({ label: `Drill into ${g}`, question: `Break down ${report}${period ? ` for ${period}` : ''} by ${g}.` }),
  },
  id: {
    recordsFallback: 'Berikut data Salesforce yang ditemukan.',
    fallback: (report: string, period: string) => `Berikut hasil dari ${report} untuk ${period}.`,
    previous: (report: string, prev: string) => ({ label: `Sama untuk ${prev}`, question: `Tampilkan ${report} untuk ${prev}.` }),
    drill: (report: string, period: string | null, g: string) =>
      ({ label: `Rinci menurut ${g}`, question: `Rinci ${report}${period ? ` untuk ${period}` : ''} menurut ${g}.` }),
  },
} as const;

// The period before an effective date literal; only literals with a literal predecessor.
const PREVIOUS: Record<string, string> = {
  THIS_FISCAL_QUARTER: 'LAST_FISCAL_QUARTER', NEXT_FISCAL_QUARTER: 'THIS_FISCAL_QUARTER', THIS_FISCAL_YEAR: 'LAST_FISCAL_YEAR',
  THIS_QUARTER: 'LAST_QUARTER', THIS_YEAR: 'LAST_YEAR', THIS_MONTH: 'LAST_MONTH',
};

// Shares are only meaningful for additive aggregates: sums and the record count.
const shareable = (key: string) => key === 'RowCount' || key.startsWith('s!');
const unitOf = (dataType: string | undefined) => (dataType === 'currency' ? 'currency' : dataType === 'percent' ? 'percent' : 'number');
// Spelled-out magnitudes / percent words (EN and ID) would let the LLM state a figure in words.
const NUMBER_WORDS = /(?<!\p{L})(?:millions?|billions?|trillions?|thousands?|percent|juta|miliar|triliun|ribu|persen)(?!\p{L})/iu;

const norm = (s: string) => s.trim().toLowerCase();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SENTINEL = '\u0001';
// Trend marks around a period-over-period value (diff/change): up or down, then END. Added only here,
// after clean() has removed control characters from the model's text, so the model cannot forge them.
export const TREND_UP = '\u0002';
export const TREND_DOWN = '\u0003';
export const TREND_END = '\u0004';
const trend = (shown: string) => (/^\+/.test(shown) ? TREND_UP : /^[-\u2212]/.test(shown) ? TREND_DOWN : '');

/**
 * Number-leak check for text the model writes outside an answer (clarifying question and choices):
 * true when any text has a digit or number word that is not inside one of the allowed names
 * (Report names from the tools), Q1-Q4, H1/H2 or FYxx.
 */
export function leaksNumbers(texts: string[], allowedNames: string[]): boolean {
  const names = [...new Set(allowedNames.map((n) => n.trim()).filter((n) => n !== '').map(escapeRe))].sort((x, y) => y.length - x.length);
  return texts.some((t) => {
    let s = t;
    if (names.length) s = s.replace(new RegExp(names.join('|'), 'giu'), ' ');
    s = s.replace(/\bFY(?:\d{2}|20\d{2})\b/gi, ' ').replace(/\b(?:Q[1-4]|H[12])\b/gi, ' ');
    return /\p{N}/u.test(s) || NUMBER_WORDS.test(s);
  });
}
function sortRows(rows: GroupedRow[], aggKey: string, sort: 'desc' | 'asc' | 'report'): GroupedRow[] {
  if (sort === 'report') return rows;
  const dir = sort === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const x = a.values[aggKey] ?? null;
    const y = b.values[aggKey] ?? null;
    if (x === null && y === null) return 0;
    if (x === null) return 1; // nulls always last
    if (y === null) return -1;
    return (x - y) * dir;
  });
}

// Rows a placeholder or the chart reads at a grouping level (leaf rows, or subtotals above the leaves).
function poolOf(result: GroupedResult, info: ReportInfo, level: number, deepest: number): GroupedRow[] {
  return level === deepest && info.format !== 'MATRIX' ? result.rows : result.subtotals.filter((r) => r.groups.length === level + 1);
}
const deepestOf = (info: ReportInfo) => Math.max(info.groupings.filter((g) => g.axis === 'down').length - 1, 0);

// {{count@qN}}: the rows shown, "at least N" when the row limit was reached or the total is higher.
function countText(lk: Lookup, locale: Locale, numFmt: Intl.NumberFormat): string {
  const shown = lk.result.rows.length;
  const capped = shown >= (lk.result.limit ?? Number.POSITIVE_INFINITY) || lk.result.total > shown;
  return (capped ? (locale === 'id' ? 'setidaknya ' : 'at least ') : '') + numFmt.format(shown);
}

// Only the object label and the Name column may be quoted in text; other cells (descriptions, datetimes) never excuse digits.
function recordTextsOf(lookups: Lookup[]): Set<string> {
  const out = new Set<string>();
  for (const l of lookups) {
    out.add(l.result.objectLabel);
    const nameCol = l.result.columns.findIndex((c) => c.field === 'Name');
    if (nameCol >= 0) for (const row of l.result.rows) { const c = row[nameCol]; if (typeof c === 'string' && c.trim()) out.add(c); }
  }
  return out;
}

// Whole-token patterns for labels with a letter, longest first, so a label "9" cannot excuse a stray 9.
const labelPatterns = (values: Iterable<string>) => [...new Set(values)].filter((v) => /\p{L}/u.test(v)).sort((x, y) => y.length - x.length)
  .map((v) => `(?<![\\p{L}\\p{Nd}])${escapeRe(v)}(?![\\p{L}\\p{Nd}])`);

const clean = (s: string) => s.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '');

function buildRecords(refs: string[] | undefined, lookups: Lookup[]): Answer['records'] {
  const records: Answer['records'] = [];
  for (const ref of [...new Set(refs ?? [])]) {
    const lk = lookups.find((l) => norm(l.ref) === norm(ref));
    if (!lk) continue;
    // An object map is identified by its related objects; automation lists and details give no context ids.
    const found = lk.kind === 'object_map' ? lk.result.columns.findIndex((c) => c.label === 'Related object')
      : lk.kind === 'setup' || lk.kind === 'journey' ? -1
        : lk.result.columns.findIndex((c) => c.field === 'Name' || c.field === 'OrderReferenceNumber' || c.field.endsWith('Number'));
    records.push({
      ref: lk.ref,
      title: lk.result.objectLabel,
      columns: lk.result.columns.map((c) => c.label),
      rows: lk.result.rows.map((row) => row.map((c) => (typeof c === 'boolean' ? String(c) : c))),
      idColumn: lk.kind === 'setup' || lk.kind === 'journey' ? -1 : found < 0 ? 0 : found,
      ...(lk.note ? { note: lk.note } : {}),
    });
  }
  return records;
}

/**
 * A chart of one record table, using only values already in it: no grouping, counting or summing.
 * Null when the columns are missing or the value column is not purely numeric.
 */
export function buildRecordChart(req: FinalAnswerInput['record_chart'], lookups: Lookup[], shownRefs: string[]): { chart: NonNullable<Answer['chart']>; rows: number } | null {
  if (!req) return null;
  // The chart's table must be shown next to it.
  if (!shownRefs.some((r) => norm(r) === norm(req.ref))) return null;
  const lk = lookups.find((l) => norm(l.ref) === norm(req.ref));
  if (!lk) return null;
  const { columns, rows } = lk.result;
  const li = columns.findIndex((c) => norm(c.label) === norm(req.label_column));
  const vi = columns.findIndex((c) => norm(c.label) === norm(req.value_column));
  if (li < 0 || vi < 0) return null;
  const points: { label: string; value: number }[] = [];
  for (const row of rows) {
    const v = row[vi];
    if (v === null || v === undefined || v === '') continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    const l = row[li];
    points.push({ label: l === null || l === undefined || String(l) === '' ? '—' : String(l), value: v });
  }
  if (points.length < 1) return null;
  if (req.type === 'pie' && points.some((p) => p.value < 0)) return null;
  const top = points.sort((a, b) => b.value - a.value).slice(0, Math.min(req.top_n ?? 10, 20));
  const col = columns[vi];
  return {
    chart: {
      type: req.type,
      categories: top.map((p) => p.label),
      series: [{ key: col.field, name: col.label, data: top.map((p) => p.value) }],
      unit: col.type === 'currency' ? 'currency' : 'number',
    },
    rows: top.length,
  };
}

/**
 * An answer from records only (final_answer with report_ids []): no headline, chart, table or
 * sources; the text may use {{count@qN}} only, and falls back to a fixed line when it has any other
 * placeholder or a figure the model typed itself.
 */
export function composeRecordAnswer(input: FinalAnswerInput, lookups: Lookup[], locale: Locale): Answer {
  const notes: Note[] = [];
  const numFmt = new Intl.NumberFormat(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 1 });
  let unknown = false;
  const filled = clean(input.text).replace(/\{\{\s*count\s*@\s*([A-Za-z0-9_]+)\s*\}\}/gi, (_m, ref: string) => {
    const lk = lookups.find((l) => norm(l.ref) === norm(ref));
    if (!lk) { unknown = true; return ''; }
    return SENTINEL + countText(lk, locale, numFmt) + SENTINEL;
  });
  if (/\{\{|\}\}/.test(filled)) unknown = true;
  const labels = labelPatterns(recordTextsOf(lookups));
  let stripped = filled.replace(new RegExp(`${SENTINEL}[^${SENTINEL}]*${SENTINEL}`, 'g'), ' ');
  if (labels.length) stripped = stripped.replace(new RegExp(labels.join('|'), 'giu'), ' ');
  stripped = stripped.replace(/\bFY(?:\d{2}|20\d{2})\b/gi, ' ').replace(/\b(?:Q[1-4]|H[12])\b/gi, ' ');
  let text = filled.split(SENTINEL).join('');
  if (unknown || /\p{N}/u.test(stripped) || NUMBER_WORDS.test(stripped) || !text.trim()) {
    text = STRINGS[locale].recordsFallback;
    notes.push('text_fallback');
  }
  const records = buildRecords(input.records, lookups);
  const rc = buildRecordChart(input.record_chart, lookups, records.map((r) => r.ref));
  return {
    text,
    headline: { label: '', value: null, formatted: '' },
    chart: rc?.chart ?? null,
    table: { columns: [], rows: [] },
    sources: [],
    records,
    followUps: [],
    notes,
    ...(rc ? { chartFrom: { records: rc.rows } } : {}),
  };
}

export function composeAnswer(input: FinalAnswerInput, runs: Run[], lookups: Lookup[], locale: Locale, currency: string, stats?: ComposeStats): Answer {
  if (runs.length === 0) throw new Error('composeAnswer needs at least one run');
  const notes: Note[] = [];
  const findRun = (ref: string | undefined) => (ref === undefined ? runs[0] : runs.find((r) => norm(r.ref) === norm(ref)));
  const chartRef = input.chart?.ref;
  const chartRunFound = findRun(chartRef);
  const chartRun = chartRunFound ?? runs[0];
  const { result, info } = chartRun;
  const headRunFound = findRun(input.headline_ref);
  const headRun = headRunFound ?? runs[0];
  const aggByKey = new Map(info.aggregates.map((a) => [a.key, a]));
  // Matrix: group_level indexes the down groupings only; across values are not expanded.
  const down = info.groupings.filter((g) => g.axis === 'down').sort((a, b) => a.level - b.level);
  const deepest = Math.max(down.length - 1, 0);
  const req = input.chart;

  // ---- chart validation (type/level/aggregates) ----
  let chartOk = req !== null && req.type !== 'table';
  const levelOk = req !== null && Number.isInteger(req.group_level) && req.group_level >= 0 && req.group_level <= deepest;
  const validKeys = req ? [...new Set(req.aggregates.filter((k) => aggByKey.has(k)))] : [];
  if (!chartRunFound) chartOk = false;
  if (chartOk && (!levelOk || validKeys.length === 0 || validKeys.length !== new Set(req!.aggregates).size)) chartOk = false;

  // The table (and placeholder lookup) uses the requested level when sensible, else the deepest.
  const level = req && levelOk ? req.group_level : deepest;
  const aggKeys = validKeys.length > 0 ? validKeys : info.aggregates.map((a) => a.key);

  // Matrix rows are down x across cells, so a matrix always reads the down totals in `subtotals`.
  // Across values are not charted in v1.
  const pool = poolOf(result, info, level, deepest);
  const sortKey = aggKeys[0];
  const sortMode = req && req.type !== 'line' ? req.sort : 'report';
  let rows = sortKey ? sortRows(pool, sortKey, sortMode) : pool;
  if (req?.top_n) rows = rows.slice(0, req.top_n);

  const categoryOf = (r: GroupedRow) => r.groups.slice(0, level + 1).map((g) => g.value).join(' / ');
  const categories = rows.map(categoryOf);

  const series = aggKeys.map((key) => ({ key, name: aggByKey.get(key)?.label ?? key, data: rows.map((r) => r.values[key] ?? null) }));
  const units = new Set(aggKeys.map((k) => unitOf(aggByKey.get(k)?.dataType)));
  const allCurrency = units.size === 1 && units.has('currency');

  if (chartOk && req) {
    // One axis cannot carry money and counts together.
    if (units.size > 1) chartOk = false;
    if (req.type === 'pie') {
      // A pie claims each slice is a share of the whole: only for one additive aggregate over all groups.
      const agg = aggByKey.get(aggKeys[0]);
      if (aggKeys.length !== 1 || !agg || agg.uniqueCount || rows.length > 8 || rows.length < pool.length
        || series[0].data.some((v) => v === null || v < 0)) chartOk = false;
    } else if (req.type === 'line') {
      const field = down[level]?.field;
      const dt = info.filterableFields.find((f) => f.field === field)?.dataType;
      if (dt !== 'date' && dt !== 'datetime') chartOk = false;
    }
  }
  if (req && req.type !== 'table' && !chartOk) notes.push('chart_fallback');

  const reportChart: Answer['chart'] = chartOk && req
    ? { type: req.type as 'bar' | 'line' | 'pie', categories, series, unit: allCurrency ? 'currency' : 'number' }
    : null;
  const records = buildRecords(input.records, lookups);
  // A Report chart wins; otherwise a chart of one record table, if the model asked for one.
  const recordChart = reportChart ? null : buildRecordChart(input.record_chart, lookups, records.map((r) => r.ref));
  const chart: Answer['chart'] = reportChart ?? recordChart?.chart ?? null;

  const table: Answer['table'] = {
    columns: [...down.slice(0, level + 1).map((g) => g.label), ...aggKeys.map((k) => aggByKey.get(k)?.label ?? k)],
    rows: rows.map((r) => [...r.groups.slice(0, level + 1).map((g) => g.value), ...aggKeys.map((k) => r.values[k] ?? null)]),
  };

  // ---- headline ----
  const headAgg = headRun.info.aggregates.find((a) => a.key === input.headline_aggregate) ?? headRun.info.aggregates[0];
  const headValue = headAgg ? (headRun.result.grandTotal[headAgg.key] ?? null) : null;
  const headline: Answer['headline'] = {
    label: headAgg?.label ?? '',
    value: headValue,
    formatted: formatValue(headValue, headAgg?.dataType ?? 'number', locale, currency),
  };

  // ---- text: fill placeholders, then number-leak check ----
  const headUnknown = !headRunFound;
  const intlLocale = locale === 'id' ? 'id-ID' : 'en-US';
  const numFmt = new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 });
  const pctFmt = new Intl.NumberFormat(intlLocale, { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });
  // The chart run reads at the chart's level; other runs at their deepest level.
  const poolFor = (run: Run) => (run === chartRun ? pool : poolOf(run.result, run.info, deepestOf(run.info), deepestOf(run.info)));
  const levelFor = (run: Run) => (run === chartRun ? level : deepestOf(run.info));
  // Analysis placeholders: a rerun of the chart's Report (another period) reads the chart's level too, so groups line up.
  const sameAsChart = (run: Run) => run !== chartRun && run.info.id === chartRun.info.id && level <= deepestOf(run.info);
  const aPoolFor = (run: Run) => (sameAsChart(run) ? poolOf(run.result, run.info, level, deepestOf(run.info)) : poolFor(run));
  const aLevelFor = (run: Run) => (sameAsChart(run) ? level : levelFor(run));
  const findGroup = (rows: GroupedRow[], lvl: number, group: string) => rows.find((r) => norm(r.groups[lvl]?.value ?? '') === norm(group));
  // Analysis placeholders: a name that sits under several parents (Alice in EMEA and APAC) is ambiguous, so no row.
  const findOnly = (rows: GroupedRow[], lvl: number, group: string) => {
    const hits = rows.filter((r) => norm(r.groups[lvl]?.value ?? '') === norm(group));
    return hits.length === 1 ? hits[0] : undefined;
  };
  const REF = '([A-Za-z0-9_]+)';
  const OPT_REF = `(?:@\\s*${REF}\\s*)?`;
  const KEY = '([^:}|]+?)';
  const re = (body: string) => new RegExp(`\\{\\{\\s*${body}\\s*\\}\\}`, 'gi');

  // Fills every placeholder in one string; `unknown` when any cannot be computed.
  const fillOne = (src: string): { out: string; unknown: boolean } => {
    let unknown = false;
    const miss = () => { unknown = true; return ''; };
    const wrap = (v: string) => SENTINEL + v + SENTINEL;
    // No sign when the shown amount rounds to zero ("Rp 0", never "+Rp 0").
    const signed = (d: number, dataType: string) => {
      const shown = formatValue(Math.abs(d), dataType, locale, currency);
      const zero = formatValue(0, dataType, locale, currency);
      return (shown === zero ? '' : d > 0 ? '+' : d < 0 ? '-' : '') + shown;
    };
    // A run's value: the grand total, or one group's value at the analysis level.
    const valueOf = (run: Run, key: string, group: string | undefined): number | null => {
      if (group === undefined) return run.result.grandTotal[key] ?? null;
      const row = findOnly(aPoolFor(run), aLevelFor(run), group);
      return row ? (row.values[key] ?? null) : null;
    };
    const ranked = (run: Run, key: string) => aPoolFor(run).map((r) => r.values[key] ?? null).filter((v): v is number => v !== null && Number.isFinite(v));
    const out = src
      .replace(/\{\{\s*period\s*(?:@\s*([A-Za-z0-9_]+)\s*)?\}\}/gi, (_m, ref?: string) => {
        const run = findRun(ref);
        if (!run) return miss();
        return wrap(periodLabel(run.result.effective.dateRange, locale));
      })
      .replace(/\{\{\s*count\s*@\s*([A-Za-z0-9_]+)\s*\}\}/gi, (_m, ref: string) => {
        const lk = lookups.find((l) => norm(l.ref) === norm(ref));
        if (!lk) return miss();
        return wrap(countText(lk, locale, numFmt));
      })
      .replace(re(`(diff|change)\\s*@\\s*${REF}\\s*,\\s*${REF}\\s*:\\s*${KEY}\\s*(?::([^}]*))?`), (_m, kind: string, refA: string, refB: string, key: string, group?: string) => {
        const a = findRun(refA);
        const b = findRun(refB);
        const agg = a?.info.aggregates.find((x) => x.key === key);
        if (!a || !b || !agg || !b.info.aggregates.some((x) => x.key === key)) return miss();
        const g = group?.trim() ? group : undefined;
        const va = valueOf(a, key, g);
        const vb = valueOf(b, key, g);
        if (va === null || vb === null) return miss();
        const shown = kind.toLowerCase() === 'diff' ? signed(va - vb, agg.dataType ?? 'number') : vb === 0 ? null : pctFmt.format(((va - vb) / Math.abs(vb)) * 100) + '%';
        if (shown === null) return miss();
        const mark = trend(shown);
        return mark ? mark + wrap(shown) + TREND_END : wrap(shown);
      })
      .replace(re(`gap\\s*${OPT_REF}:\\s*${KEY}\\s*:\\s*([^|}]+?)\\s*\\|\\s*([^}]+?)`), (_m, ref: string | undefined, key: string, ga: string, gb: string) => {
        const run = findRun(ref);
        const agg = run?.info.aggregates.find((x) => x.key === key);
        if (!run || !agg) return miss();
        const va = valueOf(run, key, ga);
        const vb = valueOf(run, key, gb);
        if (va === null || vb === null) return miss();
        return wrap(signed(va - vb, agg.dataType ?? 'number'));
      })
      .replace(re(`avg\\s*${OPT_REF}:\\s*${KEY}`), (_m, ref: string | undefined, key: string) => {
        const run = findRun(ref);
        const agg = run?.info.aggregates.find((x) => x.key === key);
        if (!run || !agg) return miss();
        const vals = ranked(run, key);
        if (vals.length === 0) return miss();
        return wrap(formatValue(vals.reduce((x, y) => x + y, 0) / vals.length, agg.dataType ?? 'number', locale, currency));
      })
      .replace(re(`rank\\s*${OPT_REF}:\\s*${KEY}\\s*:\\s*([^}]+?)`), (_m, ref: string | undefined, key: string, group: string) => {
        const run = findRun(ref);
        if (!run || !run.info.aggregates.some((x) => x.key === key)) return miss();
        const v = valueOf(run, key, group);
        if (v === null) return miss();
        const vals = ranked(run, key);
        const pos = 1 + vals.filter((x) => x > v).length;
        return wrap(`${numFmt.format(pos)} ${locale === 'id' ? 'dari' : 'of'} ${numFmt.format(vals.length)}`);
      })
      .replace(re(`topshare\\s*${OPT_REF}:\\s*${KEY}\\s*:\\s*(\\d+)`), (_m, ref: string | undefined, key: string, k: string) => {
        const run = findRun(ref);
        const agg = run?.info.aggregates.find((x) => x.key === key);
        const n = Number(k);
        if (!run || !agg || agg.uniqueCount || !shareable(key) || !Number.isInteger(n) || n < 1 || n > 10) return miss();
        const grand = run.result.grandTotal[key] ?? null;
        const vals = ranked(run, key).sort((x, y) => y - x);
        if (grand === null || grand === 0 || vals.length === 0) return miss();
        const top = vals.slice(0, n).reduce((x, y) => x + y, 0);
        return wrap(numFmt.format(Math.round((top / grand) * 1000) / 10) + '%');
      })
      .replace(re(`groups\\s*${OPT_REF}(?::\\s*${KEY})?`), (_m, ref: string | undefined, key: string | undefined) => {
        const run = findRun(ref);
        if (!run || (key !== undefined && !run.info.aggregates.some((x) => x.key === key))) return miss();
        // Same rule as rank's "of N": rows with a value for the aggregate (any aggregate when none is named).
        const n = key !== undefined ? ranked(run, key).length
          : aPoolFor(run).filter((r) => Object.values(r.values).some((v) => v !== null && v !== undefined && Number.isFinite(v))).length;
        return wrap(numFmt.format(n));
      })
      .replace(/\{\{\s*(total|value|share)\s*(?:@\s*([A-Za-z0-9_]+)\s*)?:\s*([^:}]+?)\s*(?::([^}]*))?\}\}/g, (_m, kind: string, ref: string | undefined, key: string, group?: string) => {
        const run = findRun(ref);
        const agg = run?.info.aggregates.find((a) => a.key === key);
        if (!run || !agg) return miss();
        const fmt = (v: number | null) => formatValue(v, agg.dataType ?? 'number', locale, currency);
        if (kind === 'total') return wrap(fmt(run.result.grandTotal[key] ?? null));
        if (group === undefined) return miss();
        const row = findGroup(poolFor(run), levelFor(run), group);
        if (!row) return miss();
        const v = row.values[key] ?? null;
        if (kind === 'value') return wrap(fmt(v));
        const grand = run.result.grandTotal[key] ?? null;
        if (agg.uniqueCount || !shareable(key) || v === null || grand === null || grand === 0) return miss();
        const pct = Math.round((v / grand) * 1000) / 10;
        return wrap(numFmt.format(pct) + '%');
      });
    if (/\{\{|\}\}/.test(out)) unknown = true;
    return { out, unknown };
  };

  const groupValues = new Set<string>();
  for (const run of runs) for (const r of [...run.result.rows, ...run.result.subtotals]) for (const gr of r.groups) if (gr.value.trim()) groupValues.add(gr.value);
  const recordTexts = recordTextsOf(lookups);
  const names = runs.flatMap((r) => [r.info.name, r.result.reportName]).filter((s) => s.trim() !== '').map(escapeRe);
  // Group values are Salesforce labels ("5G", "Tier 1"); only ones with a letter, whole-token, so a label "9" cannot excuse a stray 9.
  const labels = labelPatterns([...groupValues, ...recordTexts]);
  const stripWith = [...new Set(names), ...labels];
  const stripRe = stripWith.length ? new RegExp(stripWith.join('|'), 'giu') : null;
  // True when the filled string has a digit or number word the model wrote itself.
  const leaks = (filled: string) => {
    let stripped = filled.replace(new RegExp(`${SENTINEL}[^${SENTINEL}]*${SENTINEL}`, 'g'), ' ');
    if (stripRe) stripped = stripped.replace(stripRe, ' ');
    stripped = stripped
      .replace(/\bFY(?:\d{2}|20\d{2})\b/gi, ' ')
      .replace(/\b(?:Q[1-4]|H[12])\b/gi, ' ');
    return /\p{N}/u.test(stripped) || NUMBER_WORDS.test(stripped);
  };
  const unwrap = (s: string) => s.split(SENTINEL).join('');

  const filledText = fillOne(clean(input.text));
  let text = unwrap(filledText.out);
  if (headUnknown || filledText.unknown || leaks(filledText.out)) {
    const reportNames = [...new Set(runs.map((r) => r.result.reportName || r.info.name))].join(', ');
    const periods = [...new Set(runs.map((r) => periodLabel(r.result.effective.dateRange, locale)))].join(', ');
    text = STRINGS[locale].fallback(reportNames, periods);
    notes.push('text_fallback');
  }

  // ---- analysis add-on: never changes the Report above ----
  // An uncomputable placeholder drops only its item; a figure typed by the model drops the whole block.
  let analysis: Answer['analysis'];
  if (input.analysis) {
    const items = [...input.analysis.insights.map((s) => ({ s, worth: false })),
      ...(input.analysis.worth_checking !== undefined ? [{ s: input.analysis.worth_checking, worth: true }] : [])]
      .map((x) => ({ ...x, s: clean(x.s) })).filter((x) => x.s.trim() !== '');
    const filled = items.map((x) => ({ ...x, f: fillOne(x.s) }));
    let dropped = 0;
    // Uncomputable items go first, so their leftover placeholder text never counts as a typed figure.
    const kept = filled.filter((x) => !x.f.unknown);
    if (kept.some((x) => leaks(x.f.out))) {
      dropped = filled.length;
    } else {
      dropped = filled.length - kept.length;
      const insights = kept.filter((x) => !x.worth).map((x) => unwrap(x.f.out).trim());
      const worth = kept.find((x) => x.worth);
      if (insights.length > 0 || worth) {
        analysis = { insights, ...(worth ? { worthChecking: unwrap(worth.f.out).trim() } : {}) };
      }
    }
    if (stats) stats.analysisDropped = dropped;
  }

  // ---- follow-ups (code-made, max 3) ----
  // "Show as table" is a client-side view toggle, not a question.
  const t = STRINGS[locale];
  const followUps: Answer['followUps'] = [];
  const reportName = result.reportName || info.name;
  const range = result.effective.dateRange.trim();
  const prev = PREVIOUS[range];
  if (info.dateFilter && prev) followUps.push(t.previous(reportName, periodLabel(prev, locale)));
  const next = down[level + 1];
  if (level < deepest && next) followUps.push(t.drill(reportName, range ? periodLabel(range, locale) : null, next.label));

  return {
    text,
    headline,
    chart,
    table,
    sources: runs.map(({ result: r }) => ({
      reportId: r.reportId, reportName: r.reportName, url: r.url,
      period: r.effective.dateRange, filters: r.effective.filters, fetchedAt: r.fetchedAt,
    })),
    records,
    followUps: followUps.slice(0, 3),
    notes,
    ...(analysis ? { analysis } : {}),
    ...(recordChart ? { chartFrom: { records: recordChart.rows } } : {}),
  };
}
