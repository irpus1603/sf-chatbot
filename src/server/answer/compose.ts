import { z } from 'zod';
import { formatValue, periodLabel } from '@/lib/format';
import type { GroupedResult, GroupedRow, ReportInfo } from '@/server/types';
import type { LookupResult } from '@/server/sf/records';

// What the LLM submits via the final_answer tool.
export type FinalAnswerInput = {
  report_ids: string[];
  // may contain {{total[@rN]:<aggKey>}}, {{value[@rN]:<aggKey>:<groupValue>}}, {{share[@rN]:<aggKey>:<groupValue>}},
  // {{period[@rN]}} and {{count@qN}}; no @rN means the first run
  text: string;
  headline_aggregate: string;
  headline_ref?: string;
  chart: { type: 'bar' | 'line' | 'pie' | 'table'; group_level: number; aggregates: string[]; sort: 'desc' | 'asc' | 'report'; top_n?: number; ref?: string } | null;
  records?: string[];
};

export type Run = { ref: string; result: GroupedResult; info: ReportInfo };
export type Lookup = { ref: string; result: LookupResult };

export { formatValue, periodLabel };

type Locale = 'en' | 'id';
type Note = 'chart_fallback' | 'text_fallback';

export type Answer = {
  text: string;
  headline: { label: string; value: number | null; formatted: string };
  chart: { type: 'bar' | 'line' | 'pie'; categories: string[]; series: { key: string; name: string; data: (number | null)[] }[]; unit: 'currency' | 'number' } | null;
  table: { columns: string[]; rows: (string | number | null)[][] };
  sources: { reportId: string; reportName: string; url: string; period: string; filters: string[]; fetchedAt: string }[];
  records: { ref: string; title: string; columns: string[]; rows: (string | number | null)[][] }[];
  followUps: { label: string; question: string }[];
  notes: Note[];
};

const finalAnswerSchema = z.strictObject({
  report_ids: z.array(z.string()).min(1).max(3),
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
  records: z.array(z.string()).max(3).optional(),
});

export function parseFinalAnswer(input: unknown): FinalAnswerInput | null {
  const r = finalAnswerSchema.safeParse(input);
  return r.success ? (r.data as FinalAnswerInput) : null;
}

// Follow-up questions are self-contained (Report name + explicit period): the orchestrator is
// stateless and the client sends only the question.
const STRINGS = {
  en: {
    fallback: (report: string, period: string) => `Here are the results from ${report} for ${period}.`,
    previous: (report: string, prev: string) => ({ label: `Same for ${prev}`, question: `Show ${report} for ${prev}.` }),
    drill: (report: string, period: string | null, g: string) =>
      ({ label: `Drill into ${g}`, question: `Break down ${report}${period ? ` for ${period}` : ''} by ${g}.` }),
  },
  id: {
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

export function composeAnswer(input: FinalAnswerInput, runs: Run[], lookups: Lookup[], locale: Locale, currency: string): Answer {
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

  const chart: Answer['chart'] = chartOk && req
    ? { type: req.type as 'bar' | 'line' | 'pie', categories, series, unit: allCurrency ? 'currency' : 'number' }
    : null;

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
  let unknown = !headRunFound;
  const rawText = input.text.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '');
  const numFmt = new Intl.NumberFormat(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 1 });
  // The chart run reads at the chart's level; other runs at their deepest level.
  const poolFor = (run: Run) => (run === chartRun ? pool : poolOf(run.result, run.info, deepestOf(run.info), deepestOf(run.info)));
  const levelFor = (run: Run) => (run === chartRun ? level : deepestOf(run.info));
  const fill = (s: string) => s
    .replace(/\{\{\s*period\s*(?:@\s*([A-Za-z0-9_]+)\s*)?\}\}/gi, (_m, ref?: string) => {
      const run = findRun(ref);
      if (!run) { unknown = true; return ''; }
      return SENTINEL + periodLabel(run.result.effective.dateRange, locale) + SENTINEL;
    })
    .replace(/\{\{\s*count\s*@\s*([A-Za-z0-9_]+)\s*\}\}/gi, (_m, ref: string) => {
      const lk = lookups.find((l) => norm(l.ref) === norm(ref));
      if (!lk) { unknown = true; return ''; }
      const shown = lk.result.rows.length;
      const capped = shown >= (lk.result.limit ?? Number.POSITIVE_INFINITY) || lk.result.total > shown;
      return SENTINEL + (capped ? (locale === 'id' ? 'setidaknya ' : 'at least ') : '') + numFmt.format(shown) + SENTINEL;
    })
    .replace(/\{\{\s*(total|value|share)\s*(?:@\s*([A-Za-z0-9_]+)\s*)?:\s*([^:}]+?)\s*(?::([^}]*))?\}\}/g, (_m, kind: string, ref: string | undefined, key: string, group?: string) => {
      const run = findRun(ref);
      const agg = run?.info.aggregates.find((a) => a.key === key);
      if (!run || !agg) { unknown = true; return ''; }
      const fmt = (v: number | null) => formatValue(v, agg.dataType ?? 'number', locale, currency);
      if (kind === 'total') return SENTINEL + fmt(run.result.grandTotal[key] ?? null) + SENTINEL;
      if (group === undefined) { unknown = true; return ''; }
      const row = poolFor(run).find((r) => norm(r.groups[levelFor(run)]?.value ?? '') === norm(group));
      if (!row) { unknown = true; return ''; }
      const v = row.values[key] ?? null;
      if (kind === 'value') return SENTINEL + fmt(v) + SENTINEL;
      const grand = run.result.grandTotal[key] ?? null;
      if (agg.uniqueCount || !shareable(key) || v === null || grand === null || grand === 0) { unknown = true; return ''; }
      const pct = Math.round((v / grand) * 1000) / 10;
      return SENTINEL + numFmt.format(pct) + '%' + SENTINEL;
    });
  const filled = fill(rawText);

  if (/\{\{|\}\}/.test(filled)) unknown = true;
  const groupValues = new Set<string>();
  for (const run of runs) for (const r of [...run.result.rows, ...run.result.subtotals]) for (const gr of r.groups) if (gr.value.trim()) groupValues.add(gr.value);
  // Only the object label and the Name column may be quoted in text; other cells (descriptions, datetimes) never excuse digits.
  const recordTexts = new Set<string>();
  for (const l of lookups) {
    recordTexts.add(l.result.objectLabel);
    const nameCol = l.result.columns.findIndex((c) => c.field === 'Name');
    if (nameCol >= 0) for (const row of l.result.rows) { const c = row[nameCol]; if (typeof c === 'string' && c.trim()) recordTexts.add(c); }
  }
  const names = runs.flatMap((r) => [r.info.name, r.result.reportName]).filter((s) => s.trim() !== '').map(escapeRe);
  // Group values are Salesforce labels ("5G", "Tier 1"); only ones with a letter, whole-token, so a label "9" cannot excuse a stray 9.
  const labels = [...new Set([...groupValues, ...recordTexts])].filter((v) => /\p{L}/u.test(v)).sort((x, y) => y.length - x.length)
    .map((v) => `(?<![\\p{L}\\p{Nd}])${escapeRe(v)}(?![\\p{L}\\p{Nd}])`);
  let stripped = filled.replace(new RegExp(`${SENTINEL}[^${SENTINEL}]*${SENTINEL}`, 'g'), ' ');
  const stripWith = [...new Set(names), ...labels];
  if (stripWith.length) stripped = stripped.replace(new RegExp(stripWith.join('|'), 'giu'), ' ');
  stripped = stripped
    .replace(/\bFY(?:\d{2}|20\d{2})\b/gi, ' ')
    .replace(/\b(?:Q[1-4]|H[12])\b/gi, ' ');
  let text = filled.split(SENTINEL).join('');
  if (unknown || /\p{N}/u.test(stripped) || NUMBER_WORDS.test(stripped)) {
    const reportNames = [...new Set(runs.map((r) => r.result.reportName || r.info.name))].join(', ');
    const periods = [...new Set(runs.map((r) => periodLabel(r.result.effective.dateRange, locale)))].join(', ');
    text = STRINGS[locale].fallback(reportNames, periods);
    notes.push('text_fallback');
  }

  // ---- records tables ----
  const records: Answer['records'] = [];
  for (const ref of [...new Set(input.records ?? [])]) {
    const lk = lookups.find((l) => norm(l.ref) === norm(ref));
    if (!lk) continue;
    records.push({
      ref: lk.ref,
      title: lk.result.objectLabel,
      columns: lk.result.columns.map((c) => c.label),
      rows: lk.result.rows.map((row) => row.map((c) => (typeof c === 'boolean' ? String(c) : c))),
    });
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
  };
}
