import { z } from 'zod';
import type { GroupedResult, GroupedRow, ReportInfo } from '@/server/types';

// What the LLM submits via the final_answer tool.
export type FinalAnswerInput = {
  report_id: string;
  text: string; // may contain {{total:<aggKey>}}, {{value:<aggKey>:<groupValue>}}, {{share:<aggKey>:<groupValue>}}
  headline_aggregate: string;
  chart: { type: 'bar' | 'line' | 'pie' | 'table'; group_level: number; aggregates: string[]; sort: 'desc' | 'asc' | 'report'; top_n?: number } | null;
};

type Locale = 'en' | 'id';
type Note = 'chart_fallback' | 'text_fallback';

export type Answer = {
  text: string;
  headline: { label: string; value: number | null; formatted: string };
  chart: { type: 'bar' | 'line' | 'pie'; categories: string[]; series: { key: string; name: string; data: (number | null)[] }[]; unit: 'currency' | 'number' } | null;
  table: { columns: string[]; rows: (string | number | null)[][] };
  source: { reportId: string; reportName: string; url: string; period: string; filters: string[]; fetchedAt: string };
  followUps: { label: string; question: string }[];
  notes: Note[];
};

const finalAnswerSchema = z.strictObject({
  report_id: z.string(),
  text: z.string().max(2000),
  headline_aggregate: z.string(),
  chart: z.strictObject({
    type: z.enum(['bar', 'line', 'pie', 'table']),
    group_level: z.number().int().min(0),
    aggregates: z.array(z.string()).min(1).max(5),
    sort: z.enum(['desc', 'asc', 'report']),
    top_n: z.number().int().min(1).max(50).optional(),
  }).nullable(),
});

export function parseFinalAnswer(input: unknown): FinalAnswerInput | null {
  const r = finalAnswerSchema.safeParse(input);
  return r.success ? (r.data as FinalAnswerInput) : null;
}

const numberFormat = (locale: Locale) => new Intl.NumberFormat(locale === 'id' ? 'id-ID' : 'en-US', { notation: 'compact', maximumFractionDigits: 1 });

export function formatValue(v: number | null, dataType: string, locale: Locale, currency: string): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const n = numberFormat(locale).format(v).replace(/\u00a0/g, ' ');
  if (dataType === 'currency') return `${currency === 'IDR' ? 'Rp' : currency} ${n}`;
  if (dataType === 'percent') return `${n}%`;
  return n;
}

const STRINGS = {
  en: {
    defaultPeriod: "the report's default period",
    fallback: (report: string, period: string) => `Here are the results from ${report} for ${period}.`,
    previous: { label: 'Same, previous period', question: 'Show the same results for the previous period.' },
    drill: (g: string) => ({ label: `Drill into ${g}`, question: `Break these results down by ${g}.` }),
    table: { label: 'Show as table', question: 'Show these results as a table.' },
  },
  id: {
    defaultPeriod: 'periode bawaan laporan',
    fallback: (report: string, period: string) => `Berikut hasil dari ${report} untuk ${period}.`,
    previous: { label: 'Periode sebelumnya, sama', question: 'Tampilkan hasil yang sama untuk periode sebelumnya.' },
    drill: (g: string) => ({ label: `Rinci menurut ${g}`, question: `Rinci hasil ini menurut ${g}.` }),
    table: { label: 'Tampilkan sebagai tabel', question: 'Tampilkan hasil ini sebagai tabel.' },
  },
} as const;

const norm = (s: string) => s.trim().toLowerCase();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SENTINEL = '\u0001';
const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|januari|februari|maret|mei|juni|juli|agustus|oktober|desember|agu|okt|des';
const CUES = `Q[1-4]|FY|H[12]|in|since|during|of|tahun|sejak|pada|kuartal|${MONTHS}`;
const PERIOD_TOKEN = `Q[1-4]|H[12]|FY\\d{2,4}|${MONTHS}`;
// A bare year counts as a period word only after a cue and before end/punctuation/period token, and only near the data's year.
const YEAR_PHRASE = new RegExp(`\\b(?:${CUES})\\s+((?:19|20)\\d{2})(?=\\s*$|[.,;:!?)]|\\s+(?:${PERIOD_TOKEN})\\b)`, 'gi');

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

export function composeAnswer(input: FinalAnswerInput, result: GroupedResult, info: ReportInfo, locale: Locale, currency: string): Answer {
  const notes: Note[] = [];
  const aggByKey = new Map(info.aggregates.map((a) => [a.key, a]));
  // Matrix: group_level indexes the down groupings only; across values are not expanded.
  const down = info.groupings.filter((g) => g.axis === 'down').sort((a, b) => a.level - b.level);
  const deepest = Math.max(down.length - 1, 0);
  const req = input.chart;

  // ---- chart validation (type/level/aggregates) ----
  let chartOk = req !== null && req.type !== 'table';
  const levelOk = req !== null && Number.isInteger(req.group_level) && req.group_level >= 0 && req.group_level <= deepest;
  const validKeys = req ? [...new Set(req.aggregates.filter((k) => aggByKey.has(k)))] : [];
  if (chartOk && (!levelOk || validKeys.length === 0 || validKeys.length !== new Set(req!.aggregates).size)) chartOk = false;

  // The table (and placeholder lookup) uses the requested level when sensible, else the deepest.
  const level = req && levelOk ? req.group_level : deepest;
  const aggKeys = validKeys.length > 0 ? validKeys : info.aggregates.map((a) => a.key);

  // Matrix rows are down x across cells, so a matrix always reads the down totals in `subtotals`.
  // Across values are not charted in v1.
  const pool = level === deepest && info.format !== 'MATRIX' ? result.rows : result.subtotals.filter((r) => r.groups.length === level + 1);
  const sortKey = aggKeys[0];
  const sortMode = req && req.type !== 'line' ? req.sort : 'report';
  let rows = sortKey ? sortRows(pool, sortKey, sortMode) : pool;
  if (req?.top_n) rows = rows.slice(0, req.top_n);

  const categoryOf = (r: GroupedRow) => r.groups.slice(0, level + 1).map((g) => g.value).join(' / ');
  const categories = rows.map(categoryOf);

  const series = aggKeys.map((key) => ({ key, name: aggByKey.get(key)?.label ?? key, data: rows.map((r) => r.values[key] ?? null) }));
  const allCurrency = aggKeys.length > 0 && aggKeys.every((k) => aggByKey.get(k)?.dataType === 'currency');

  if (chartOk && req) {
    if (req.type === 'pie') {
      if (aggKeys.length !== 1 || rows.length > 8 || series[0].data.some((v) => v !== null && v < 0)) chartOk = false;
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
  const headAgg = aggByKey.get(input.headline_aggregate) ?? info.aggregates[0];
  const headValue = headAgg ? (result.grandTotal[headAgg.key] ?? null) : null;
  const headline: Answer['headline'] = {
    label: headAgg?.label ?? '',
    value: headValue,
    formatted: formatValue(headValue, headAgg?.dataType ?? 'number', locale, currency),
  };

  // ---- text: fill placeholders, then number-leak check ----
  const fmtAgg = (key: string, v: number | null) => formatValue(v, aggByKey.get(key)?.dataType ?? 'number', locale, currency);
  let unknown = false;
  const rawText = input.text.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '');
  const filled = rawText.replace(/\{\{\s*(total|value|share)\s*:\s*([^:}]+?)\s*(?::([^}]*))?\}\}/g, (_m, kind: string, key: string, group?: string) => {
    const agg = aggByKey.get(key);
    if (!agg) { unknown = true; return ''; }
    if (kind === 'total') return SENTINEL + fmtAgg(key, result.grandTotal[key] ?? null) + SENTINEL;
    if (group === undefined) { unknown = true; return ''; }
    const row = pool.find((r) => norm(r.groups[level]?.value ?? '') === norm(group));
    if (!row) { unknown = true; return ''; }
    const v = row.values[key] ?? null;
    if (kind === 'value') return SENTINEL + fmtAgg(key, v) + SENTINEL;
    const grand = result.grandTotal[key] ?? null;
    if (agg.uniqueCount || v === null || grand === null || grand === 0) { unknown = true; return ''; }
    const pct = Math.round((v / grand) * 1000) / 10;
    return SENTINEL + new Intl.NumberFormat(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 1 }).format(pct) + '%' + SENTINEL;
  });

  if (/\{\{|\}\}/.test(filled)) unknown = true;
  const groupValues = new Set<string>();
  for (const r of [...result.rows, ...result.subtotals]) for (const gr of r.groups) if (gr.value.trim()) groupValues.add(gr.value);
  const names = [info.name, result.reportName, result.effective.dateRange].filter((s) => s.trim() !== '').map(escapeRe);
  // Group values are Salesforce labels ("5G", "Tier 1"); only ones with a letter, whole-token, so a label "9" cannot excuse a stray 9.
  const labels = [...groupValues].filter((v) => /\p{L}/u.test(v)).sort((x, y) => y.length - x.length)
    .map((v) => `(?<![\\p{L}\\p{Nd}])${escapeRe(v)}(?![\\p{L}\\p{Nd}])`);
  const fetchedYear = new Date(result.fetchedAt).getUTCFullYear();
  const okYears = new Set<number>(Number.isFinite(fetchedYear) ? Array.from({ length: 11 }, (_, k) => fetchedYear - 5 + k) : []);
  for (const y of result.effective.dateRange.match(/\b(?:19|20)\d{2}\b/g) ?? []) okYears.add(Number(y));
  let stripped = filled.replace(new RegExp(`${SENTINEL}[^${SENTINEL}]*${SENTINEL}`, 'g'), ' ');
  const stripWith = [...names, ...labels];
  if (stripWith.length) stripped = stripped.replace(new RegExp(stripWith.join('|'), 'giu'), ' ');
  stripped = stripped
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(YEAR_PHRASE, (m, y: string) => (okYears.has(Number(y)) ? ' ' : m))
    .replace(/\bFY\s?\d{2,4}\b/gi, ' ')
    .replace(/\bQ[1-4]\b/gi, ' ');
  let text = filled.split(SENTINEL).join('');
  if (unknown || /\p{N}/u.test(stripped)) {
    text = STRINGS[locale].fallback(result.reportName, result.effective.dateRange || STRINGS[locale].defaultPeriod);
    notes.push('text_fallback');
  }

  // ---- follow-ups (code-made, max 3) ----
  const t = STRINGS[locale];
  const followUps: Answer['followUps'] = [];
  if (info.dateFilter) followUps.push({ ...t.previous });
  const next = down[level + 1];
  if (level < deepest && next) followUps.push(t.drill(next.label));
  if (chart) followUps.push({ ...t.table });

  return {
    text,
    headline,
    chart,
    table,
    source: {
      reportId: result.reportId, reportName: result.reportName, url: result.url,
      period: result.effective.dateRange, filters: result.effective.filters, fetchedAt: result.fetchedAt,
    },
    followUps: followUps.slice(0, 3),
    notes,
  };
}
