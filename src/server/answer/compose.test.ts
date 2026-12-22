import { describe, expect, it } from 'vitest';
import type { GroupedResult, ReportInfo } from '@/server/types';
import { shapeFactMap } from '@/server/sf/runReport';
import { composeAnswer, composeRecordAnswer, formatValue, leaksNumbers, parseFinalAnswer, TREND_DOWN, TREND_END, TREND_UP, type FinalAnswerInput, type Lookup } from './compose';

// Trend marks are checked in their own test; value tests read the text without them.
const unmark = (s: string) => s.replace(/[\u0002-\u0004]/g, '');
const plain = (a: ReturnType<typeof composeAnswer>): ReturnType<typeof composeAnswer> => ({
  ...a,
  text: unmark(a.text),
  ...(a.analysis ? { analysis: { ...a.analysis, insights: a.analysis.insights.map(unmark), ...(a.analysis.worthChecking !== undefined ? { worthChecking: unmark(a.analysis.worthChecking) } : {}) } } : {}),
});

const AMT = 's!CDF1';
const UNQ = 'u!ACC';
const info: ReportInfo = {
  id: 'R1', name: 'Revenue by Segment', description: '', folder: 'F', format: 'SUMMARY', supported: true,
  groupings: [
    { field: 'SEGMENT', label: 'Segment', level: 0, axis: 'down' },
    { field: 'PRODUCT', label: 'Product', level: 1, axis: 'down' },
  ],
  aggregates: [
    { key: AMT, label: 'Amount', dataType: 'currency', uniqueCount: false },
    { key: UNQ, label: 'Accounts', dataType: 'int', uniqueCount: true },
  ],
  dateFilter: { column: 'CLOSE_DATE', label: 'Close Date', defaultLiteral: 'THIS_FISCAL_QUARTER' },
  filterableFields: [
    { field: 'SEGMENT', label: 'Segment', dataType: 'string' },
    { field: 'PRODUCT', label: 'Product', dataType: 'string' },
  ],
  url: 'https://x.example/lightning/r/Report/R1/view',
  notes: '', added: false,
};
const g = (segment: string, product?: string) => [
  { field: 'SEGMENT', label: 'Segment', value: segment },
  ...(product ? [{ field: 'PRODUCT', label: 'Product', value: product }] : []),
];
const result: GroupedResult = {
  reportId: 'R1', reportName: 'Revenue by Segment', url: info.url, fetchedAt: '2026-12-19T01:00:00Z',
  rows: [
    { groups: g('Connectivity', 'Data'), values: { [AMT]: 4e9, [UNQ]: 10 } },
    { groups: g('Connectivity', 'Voice'), values: { [AMT]: 1.5e9, [UNQ]: 7 } },
    { groups: g('Cloud', 'Hosting'), values: { [AMT]: 2.6e9, [UNQ]: 5 } },
  ],
  // Deliberately not equal to the sum of the leaves: proves code reads subtotals.
  subtotals: [
    { groups: g('Connectivity'), values: { [AMT]: 5.9e9, [UNQ]: 15 } },
    { groups: g('Cloud'), values: { [AMT]: 2.6e9, [UNQ]: 5 } },
  ],
  grandTotal: { [AMT]: 8.5e9, [UNQ]: 20 },
  effective: { dateRange: 'This Fiscal Quarter', filters: ['Region equals West'] },
};
const base = (over: Partial<FinalAnswerInput> = {}): FinalAnswerInput => ({
  report_ids: ['R1'], text: 'Connectivity leads.', headline_aggregate: AMT,
  chart: { type: 'bar', group_level: 0, aggregates: [AMT], sort: 'desc' }, ...over,
});
const compose = (i: FinalAnswerInput, locale: 'en' | 'id' = 'en', r = result, inf = info) =>
  composeAnswer(i, [{ ref: 'r1', result: r, info: inf }], [], locale, 'IDR');

describe('placeholders', () => {
  it('fills share and total, en and id', () => {
    const t = '{{share:s!CDF1:Connectivity}} from Connectivity of {{total:s!CDF1}}.';
    expect(compose(base({ text: t })).text).toBe('69.4% from Connectivity of Rp 8.5B.');
    expect(compose(base({ text: '{{total:s!CDF1}}' }), 'id').text).toBe('Rp 8,5 M');
  });
  it('fills value, case-insensitive trimmed group match', () => {
    expect(compose(base({ text: '{{value:s!CDF1: cloud }}' })).text).toBe('Rp 2.6B');
  });
  it('unknown group, unknown aggregate or share on unique count falls back', () => {
    for (const text of ['{{value:s!CDF1:Nope}}', '{{total:s!ZZZ}}', '{{share:u!ACC:Cloud}}']) {
      const a = compose(base({ text }));
      expect(a.notes).toContain('text_fallback');
    }
  });
  it('shares only for sum and record-count aggregates', () => {
    const agg = (key: string, dataType = 'currency') => ({ key, label: key, dataType, uniqueCount: false });
    const keys = ['a!CDF1', 'm!CDF1', 'mx!CDF1', 'RowCount', 's!CDF1'];
    const inf: ReportInfo = { ...info, aggregates: keys.map((k) => agg(k, k === 'RowCount' ? 'int' : 'currency')) };
    const vals = Object.fromEntries(keys.map((k) => [k, 1]));
    const tot = Object.fromEntries(keys.map((k) => [k, 4]));
    const r: GroupedResult = { ...result, subtotals: [{ groups: g('Cloud'), values: vals }, { groups: g('Connectivity'), values: vals }], grandTotal: tot };
    for (const k of ['a!CDF1', 'm!CDF1', 'mx!CDF1']) {
      expect(compose(base({ text: `{{share:${k}:Cloud}}` }), 'en', r, inf).notes, k).toContain('text_fallback');
    }
    expect(compose(base({ text: '{{share:RowCount:Cloud}}' }), 'en', r, inf).text).toBe('25%');
    expect(compose(base({ text: '{{share:s!CDF1:Cloud}}' }), 'en', r, inf).text).toBe('25%');
  });
  it('group lookup uses the selected level', () => {
    const a = compose(base({ text: '{{value:s!CDF1:Data}}', chart: { type: 'bar', group_level: 1, aggregates: [AMT], sort: 'desc' } }));
    expect(a.text).toBe('Rp 4B');
    expect(compose(base({ text: '{{value:s!CDF1:Data}}' })).notes).toContain('text_fallback');
  });
});

describe('text validation', () => {
  it('rejects a stray number and uses the localized template', () => {
    const a = compose(base({ text: 'Revenue is 9 billion' }));
    expect(a.notes).toContain('text_fallback');
    expect(a.text).toBe('Here are the results from Revenue by Segment for This Fiscal Quarter.');
    expect(compose(base({ text: 'Revenue is 9 billion' }), 'id').text)
      .toBe('Berikut hasil dari Revenue by Segment untuk This Fiscal Quarter.');
  });
  it('keeps period tokens and the report name', () => {
    const t = 'Revenue rose in Q4 FY26, H1 and Q1–Q4 in Revenue by Segment.';
    const a = compose(base({ text: t }));
    expect(a.text).toBe(t);
    expect(a.notes).toEqual([]);
  });
  it('rejects digits that are not period words', () => {
    expect(compose(base({ text: 'The top 3 segments' })).notes).toContain('text_fallback');
  });
  it('rejects placeholder-like text with digits outside placeholders', () => {
    expect(compose(base({ text: '{{total:s!CDF1}} and 12 more' })).notes).toContain('text_fallback');
  });
});

describe('text hardening', () => {
  it('control characters cannot hide digits', () => {
    expect(compose(base({ text: 'Revenue is \u00019 billion\u0001.' })).notes).toContain('text_fallback');
  });
  it('malformed or unknown placeholders fall back', () => {
    for (const text of ['See {{revenue}} now', 'Is {{median:s!CDF1}}', 'Total {{total:s!CDF1']) {
      expect(compose(base({ text })).notes).toContain('text_fallback');
    }
  });
  it('bare years and dates are digits: always text_fallback', () => {
    for (const text of [
      'Revenue rose in 2026.', 'Revenue rose in 2026', 'since March 2026, revenue grew', 'A total of 2024.',
      'Deals closed rose to a total of 2025.', 'Open opportunities: count of 2026, up.', 'Jumlah akun mencapai total sejak 2023!',
      'Total transaksi pada 2025.', 'The count is in 2028 jan', 'A total of 2010 deals closed.', 'Revenue of 2050 million.',
      'An increase in 1999 new accounts.', 'During 2000 calls we closed.', 'Terjadi pada 2015 transaksi.', 'Sales may 2010 units.',
      'Revenue reached 2020 Q1 levels', 'We closed 2010 deals.', 'Revenue rose in 1999.', 'Since 2026-01-01 it rose.',
    ]) {
      expect(compose(base({ text })).notes, text).toContain('text_fallback');
    }
    expect(compose(base({ text: 'Revenue rose in Q4 FY26' })).notes).toEqual([]);
    expect(compose(base({ text: 'Revenue rose in FY2026' })).notes).toEqual([]);
    for (const text of ['Revenue rose in FY 9000', 'Revenue rose in FY9000', 'Revenue rose in FY 26', 'Revenue rose in FY202']) {
      expect(compose(base({ text })).notes, text).toContain('text_fallback');
    }
  });
  it('spelled-out magnitudes and percent words outside placeholders are leaks, en and id', () => {
    for (const text of [
      'Revenue is {{total:s!CDF1}}, about four million more.', 'Cloud grew by ten percent.', 'Two billion in Cloud.',
      'A trillion in pipeline.', 'Several thousand deals.', 'Thousands of deals closed.',
      'Pendapatan naik lima juta.', 'Cloud tumbuh sepuluh persen.', 'Dua miliar dari Cloud.', 'Satu triliun.', 'Tiga ribu transaksi.',
    ]) {
      expect(compose(base({ text })).notes, text).toContain('text_fallback');
    }
    expect(compose(base({ text: 'Cloud holds {{share:s!CDF1:Cloud}} of {{total:s!CDF1}}.' })).notes).toEqual([]);
    expect(compose(base({ text: 'Connectivity leads, ahead of Cloud.' }), 'id').notes).toEqual([]);
  });
  it('{{period}} is filled by code, localized, and not subject to the digit check', () => {
    const t = 'Revenue for {{period}} was {{total:s!CDF1}}.';
    const withRange = (dateRange: string): GroupedResult => ({ ...result, effective: { dateRange, filters: [] } });
    const lit = compose(base({ text: t }), 'en', withRange('THIS_FISCAL_QUARTER'));
    expect(lit.text).toBe('Revenue for this fiscal quarter was Rp 8.5B.');
    expect(lit.notes).toEqual([]);
    expect(compose(base({ text: t }), 'id', withRange('LAST_FISCAL_YEAR')).text).toBe('Revenue for tahun fiskal lalu was Rp 8,5 M.');
    const custom = '2026-10-01..2026-12-31';
    const en = compose(base({ text: t }), 'en', withRange(custom));
    expect(en.text).toBe('Revenue for 1 Oct 2026 – 31 Dec 2026 was Rp 8.5B.');
    expect(en.notes).toEqual([]);
    expect(compose(base({ text: '{{period}}' }), 'id', withRange(custom)).text).toBe('1 Okt 2026 – 31 Des 2026');
    expect(compose(base({ text: '{{period}}' }), 'en', withRange('')).text).toBe("the report's default period");
  });
  it('fallback template uses the readable period label', () => {
    const r: GroupedResult = { ...result, effective: { dateRange: 'THIS_YEAR', filters: [] } };
    expect(compose(base({ text: 'is 9' }), 'en', r).text).toBe('Here are the results from Revenue by Segment for this year.');
  });
  it('other numeric characters are not digits to hide behind', () => {
    for (const text of ['Revenue is \u2468 billion', 'Revenue is 2\u00b3']) {
      expect(compose(base({ text })).notes).toContain('text_fallback');
    }
  });
  it('strips known group labels that contain digits', () => {
    const r: GroupedResult = { ...result, rows: [{ groups: g('5G'), values: { [AMT]: 1, [UNQ]: 1 } }], subtotals: [] };
    const one: ReportInfo = { ...info, groupings: [info.groupings[0]] };
    expect(compose(base({ text: '5G leads.' }), 'en', r, one).notes).toEqual([]);
    expect(compose(base({ text: '6G leads.' }), 'en', r, one).notes).toContain('text_fallback');
  });
  it('empty date range uses the default-period wording', () => {
    const r: GroupedResult = { ...result, effective: { dateRange: '', filters: [] } };
    expect(compose(base({ text: 'is 9' }), 'en', r).text).toBe("Here are the results from Revenue by Segment for the report's default period.");
    expect(compose(base({ text: 'is 9' }), 'id', r).text).toContain('periode bawaan laporan');
  });
});

describe('chart and table', () => {
  it('top_n 1 desc keeps the top category', () => {
    const a = compose(base({ chart: { type: 'bar', group_level: 0, aggregates: [AMT], sort: 'desc', top_n: 1 } }));
    expect(a.chart?.categories).toEqual(['Connectivity']);
    expect(a.table.rows).toEqual([['Connectivity', 5.9e9]]);
  });
  it('sorts asc and keeps report order', () => {
    const asc = compose(base({ chart: { type: 'bar', group_level: 0, aggregates: [AMT], sort: 'asc' } }));
    expect(asc.chart?.categories).toEqual(['Cloud', 'Connectivity']);
    const rep = compose(base({ chart: { type: 'bar', group_level: 0, aggregates: [AMT], sort: 'report' } }));
    expect(rep.chart?.categories).toEqual(['Connectivity', 'Cloud']);
  });
  it('group_level 0 reads subtotals, not summed leaves; deepest reads leaves', () => {
    const a = compose(base());
    expect(a.chart?.series[0].data).toEqual([5.9e9, 2.6e9]);
    expect(a.chart?.unit).toBe('currency');
    expect(a.chart?.series[0]).toMatchObject({ key: AMT, name: 'Amount' });
    const leaf = compose(base({ chart: { type: 'bar', group_level: 1, aggregates: [AMT], sort: 'desc' } }));
    expect(leaf.chart?.categories).toEqual(['Connectivity / Data', 'Cloud / Hosting', 'Connectivity / Voice']);
    expect(leaf.table.columns).toEqual(['Segment', 'Product', 'Amount']);
    expect(leaf.table.rows[0]).toEqual(['Connectivity', 'Data', 4e9]);
  });
  it('pie with two aggregates falls back but keeps the table', () => {
    const a = compose(base({ chart: { type: 'pie', group_level: 0, aggregates: [AMT, UNQ], sort: 'desc' } }));
    expect(a.chart).toBeNull();
    expect(a.notes).toContain('chart_fallback');
    expect(a.table.rows.length).toBe(2);
    expect(a.table.columns).toEqual(['Segment', 'Amount', 'Accounts']);
  });
  it('pie falls back on negative values and more than 8 slices', () => {
    const neg: GroupedResult = { ...result, subtotals: [
      { groups: g('A'), values: { [AMT]: -1 } }, { groups: g('B'), values: { [AMT]: 2 } }] };
    expect(compose(base({ chart: { type: 'pie', group_level: 0, aggregates: [AMT], sort: 'desc' } }), 'en', neg).notes).toContain('chart_fallback');
    const many: GroupedResult = { ...result, subtotals: Array.from({ length: 9 }, (_, i) => ({ groups: g(`S${i}`), values: { [AMT]: i + 1 } })) };
    expect(compose(base({ chart: { type: 'pie', group_level: 0, aggregates: [AMT], sort: 'desc' } }), 'en', many).chart).toBeNull();
  });
  it('pie never misstates shares: falls back on top_n truncation, nulls and unique counts', () => {
    const pie = (over: Partial<NonNullable<FinalAnswerInput['chart']>> = {}) =>
      base({ chart: { type: 'pie', group_level: 0, aggregates: [AMT], sort: 'desc', ...over } });
    expect(compose(pie()).chart?.type).toBe('pie');
    const cut = compose(pie({ top_n: 1 }));
    expect(cut.chart).toBeNull();
    expect(cut.notes).toContain('chart_fallback');
    expect(cut.table.rows.length).toBe(1);
    const withNull: GroupedResult = { ...result, subtotals: [
      { groups: g('A'), values: { [AMT]: null } }, { groups: g('B'), values: { [AMT]: 2 } }] };
    expect(compose(pie(), 'en', withNull).chart).toBeNull();
    const u = compose(pie({ aggregates: [UNQ] }));
    expect(u.chart).toBeNull();
    expect(u.notes).toContain('chart_fallback');
    expect(compose(base({ chart: { type: 'bar', group_level: 0, aggregates: [UNQ], sort: 'desc' } })).chart?.type).toBe('bar');
  });
  it('a chart mixing currency with counts falls back to the table', () => {
    const mixed = compose(base({ chart: { type: 'bar', group_level: 0, aggregates: [AMT, UNQ], sort: 'desc' } }));
    expect(mixed.chart).toBeNull();
    expect(mixed.notes).toContain('chart_fallback');
    expect(mixed.table.columns).toEqual(['Segment', 'Amount', 'Accounts']);
    const CNT = 'RowCount';
    const counts: ReportInfo = { ...info, aggregates: [...info.aggregates, { key: CNT, label: 'Record Count', dataType: 'int', uniqueCount: false }] };
    const r: GroupedResult = { ...result, subtotals: result.subtotals.map((x) => ({ ...x, values: { ...x.values, [CNT]: 3 } })) };
    const same = compose(base({ chart: { type: 'bar', group_level: 0, aggregates: [UNQ, CNT], sort: 'desc' } }), 'en', r, counts);
    expect(same.chart?.unit).toBe('number');
  });
  it('falls back on unknown aggregate and out-of-range level', () => {
    expect(compose(base({ chart: { type: 'bar', group_level: 0, aggregates: ['s!NOPE'], sort: 'desc' } })).notes).toContain('chart_fallback');
    const a = compose(base({ chart: { type: 'bar', group_level: 5, aggregates: [AMT], sort: 'desc' } }));
    expect(a.chart).toBeNull();
    expect(a.notes).toContain('chart_fallback');
    expect(a.table.rows.length).toBe(3);
  });
  it('line needs a date grouping', () => {
    const line = base({ chart: { type: 'line', group_level: 0, aggregates: [AMT], sort: 'report' } });
    expect(compose(line).chart).toBeNull();
    const dated: ReportInfo = { ...info, filterableFields: [{ field: 'SEGMENT', label: 'Segment', dataType: 'date' }] };
    expect(compose(line, 'en', result, dated).chart?.type).toBe('line');
  });
  it('table type and null chart give no chart and no fallback note', () => {
    const t = compose(base({ chart: { type: 'table', group_level: 1, aggregates: [AMT, UNQ], sort: 'desc' } }));
    expect(t.chart).toBeNull();
    expect(t.notes).toEqual([]);
    expect(t.table.rows.length).toBe(3);
    const n = compose(base({ chart: null }));
    expect(n.chart).toBeNull();
    expect(n.notes).toEqual([]);
    expect(n.table.columns).toEqual(['Segment', 'Product', 'Amount', 'Accounts']);
  });
  it('matrix reads down totals from shapeFactMap, never cells', () => {
    const cell = (v: number) => ({ aggregates: [{ value: v }, { value: 1 }] });
    const run = {
      groupingsDown: { groupings: [{ key: '0', label: 'Connectivity' }, { key: '1', label: 'Cloud' }] },
      groupingsAcross: { groupings: [{ key: '0', label: 'West' }, { key: '1', label: 'East' }] },
      factMap: { '0!0': cell(1), '0!1': cell(2), '1!0': cell(3), '1!1': cell(4), '0!T': cell(3), '1!T': cell(7), 'T!T': cell(10) },
    };
    const m: ReportInfo = { ...info, format: 'MATRIX', groupings: [
      { field: 'SEGMENT', label: 'Segment', level: 0, axis: 'down' },
      { field: 'REGION', label: 'Region', level: 0, axis: 'across' },
    ] };
    const r = shapeFactMap(run, m, 'x');
    const a = compose(base({ text: 'Connectivity: {{value:s!CDF1:Connectivity}}, {{share:s!CDF1:Cloud}}' }), 'en', r, m);
    expect(a.text).toBe('Connectivity: Rp 3, 70%');
    expect(a.chart?.categories).toEqual(['Cloud', 'Connectivity']);
    expect(a.chart?.series[0].data).toEqual([7, 3]);
  });
  it('line charts ignore sort and keep report order', () => {
    const dated: ReportInfo = { ...info, filterableFields: [{ field: 'SEGMENT', label: 'Segment', dataType: 'date' }] };
    const a = compose(base({ chart: { type: 'line', group_level: 0, aggregates: [AMT], sort: 'asc' } }), 'en', result, dated);
    expect(a.chart?.categories).toEqual(['Connectivity', 'Cloud']);
  });
});

describe('headline, source, follow-ups', () => {
  it('headline uses grandTotal; invalid key falls to first aggregate', () => {
    expect(compose(base()).headline).toEqual({ label: 'Amount', value: 8.5e9, formatted: 'Rp 8.5B' });
    expect(compose(base({ headline_aggregate: 'nope' })).headline.label).toBe('Amount');
    expect(compose(base({ headline_aggregate: UNQ })).headline).toEqual({ label: 'Accounts', value: 20, formatted: '20' });
  });
  it('source comes from result.effective', () => {
    expect(compose(base()).sources[0]).toEqual({
      reportId: 'R1', reportName: 'Revenue by Segment', url: info.url, period: 'This Fiscal Quarter',
      filters: ['Region equals West'], fetchedAt: '2026-12-19T01:00:00Z',
    });
  });
  it('follow-ups are self-contained questions naming the Report and an explicit period', () => {
    const at = (dateRange: string): GroupedResult => ({ ...result, effective: { dateRange, filters: [] } });
    const f = compose(base(), 'en', at('THIS_FISCAL_QUARTER')).followUps;
    expect(f).toEqual([
      { label: 'Same for last fiscal quarter', question: 'Show Revenue by Segment for last fiscal quarter.' },
      { label: 'Drill into Product', question: 'Break down Revenue by Segment for this fiscal quarter by Product.' },
    ]);
    const id = compose(base(), 'id', at('THIS_YEAR')).followUps;
    expect(id).toEqual([
      { label: 'Sama untuk tahun lalu', question: 'Tampilkan Revenue by Segment untuk tahun lalu.' },
      { label: 'Rinci menurut Product', question: 'Rinci Revenue by Segment untuk tahun ini menurut Product.' },
    ]);
    const prev = (dr: string) => compose(base(), 'en', at(dr)).followUps[0]?.question;
    expect(prev('THIS_MONTH')).toBe('Show Revenue by Segment for last month.');
    expect(prev('THIS_QUARTER')).toBe('Show Revenue by Segment for last quarter.');
    expect(prev('THIS_FISCAL_YEAR')).toBe('Show Revenue by Segment for last fiscal year.');
    expect(prev('NEXT_FISCAL_QUARTER')).toBe('Show Revenue by Segment for this fiscal quarter.');
  });
  it('no previous-period chip without a sensible previous literal; no drill at the deepest level; no table chip', () => {
    const at = (dateRange: string): GroupedResult => ({ ...result, effective: { dateRange, filters: [] } });
    for (const dr of ['LAST_FISCAL_QUARTER', 'LAST_YEAR', '2026-10-01..2026-12-31', '']) {
      expect(compose(base(), 'en', at(dr)).followUps.map((x) => x.label), dr).toEqual(['Drill into Product']);
    }
    expect(compose(base(), 'en', at('')).followUps[0].question).toBe('Break down Revenue by Segment by Product.');
    const deep = compose(base({ chart: { type: 'bar', group_level: 1, aggregates: [AMT], sort: 'desc' } }), 'en', at('THIS_YEAR')).followUps;
    expect(deep.map((x) => x.label)).toEqual(['Same for last year']);
    const noDate = compose(base(), 'en', at('THIS_YEAR'), { ...info, dateFilter: null }).followUps;
    expect(noDate.map((x) => x.label)).toEqual(['Drill into Product']);
  });
});

describe('formatValue', () => {
  it('formats by data type and locale', () => {
    expect(formatValue(8.5e9, 'currency', 'en', 'IDR')).toBe('Rp 8.5B');
    expect(formatValue(2.6e6, 'currency', 'id', 'IDR')).toBe('Rp 2,6 jt');
    expect(formatValue(12.34, 'percent', 'en', 'IDR')).toBe('12.3%');
    expect(formatValue(1500, 'int', 'en', 'IDR')).toBe('1.5K');
    expect(formatValue(null, 'currency', 'en', 'IDR')).toBe('—');
  });
});

describe('parseFinalAnswer', () => {
  const ok = { report_ids: ['R1'], text: 'hi', headline_aggregate: AMT, chart: { type: 'bar', group_level: 0, aggregates: [AMT], sort: 'desc', top_n: 5 } };
  it('accepts valid input and null chart', () => {
    expect(parseFinalAnswer(ok)).toEqual(ok);
    expect(parseFinalAnswer({ ...ok, report_ids: [], records: ['q1'] })?.report_ids).toEqual([]);
    expect(parseFinalAnswer({ ...ok, chart: null })?.chart).toBeNull();
  });
  it('rejects invalid shapes', () => {
    expect(parseFinalAnswer(null)).toBeNull();
    expect(parseFinalAnswer({ ...ok, text: 'x'.repeat(2001) })).toBeNull();
    expect(parseFinalAnswer({ ...ok, extra: 1 })).toBeNull();
    expect(parseFinalAnswer({ ...ok, chart: { ...ok.chart, group_level: -1 } })).toBeNull();
    expect(parseFinalAnswer({ ...ok, chart: { ...ok.chart, aggregates: [] } })).toBeNull();
    expect(parseFinalAnswer({ ...ok, chart: { ...ok.chart, aggregates: ['a', 'b', 'c', 'd', 'e', 'f'] } })).toBeNull();
    expect(parseFinalAnswer({ ...ok, chart: { ...ok.chart, top_n: 51 } })).toBeNull();
    expect(parseFinalAnswer({ ...ok, chart: { ...ok.chart, type: 'donut' } })).toBeNull();
    expect(parseFinalAnswer({ ...ok, chart: { ...ok.chart, extra: 1 } })).toBeNull();
  });
});

describe('multi-report composition', () => {
  const info2: ReportInfo = {
    ...info, id: 'R2', name: 'Pipeline by Region', url: 'https://x.example/lightning/r/Report/R2/view',
    groupings: [{ field: 'REGION', label: 'Region', level: 0, axis: 'down' }],
    aggregates: [{ key: 's!AMT2', label: 'Pipeline', dataType: 'currency', uniqueCount: false }],
  };
  const result2: GroupedResult = {
    reportId: 'R2', reportName: 'Pipeline by Region', url: info2.url, fetchedAt: '2026-12-19T02:00:00Z',
    rows: [
      { groups: [{ field: 'REGION', label: 'Region', value: 'West' }], values: { 's!AMT2': 3e9 } },
      { groups: [{ field: 'REGION', label: 'Region', value: 'East' }], values: { 's!AMT2': 1e9 } },
    ],
    subtotals: [], grandTotal: { 's!AMT2': 4e9 },
    effective: { dateRange: 'THIS_YEAR', filters: [] },
  };
  const runs = [{ ref: 'r1', result, info }, { ref: 'r2', result: result2, info: info2 }];
  const lookup = {
    ref: 'q1',
    result: {
      object: 'Opportunity', objectLabel: 'Opportunity',
      columns: [{ field: 'Name', label: 'Name', type: 'string' }, { field: 'Amount', label: 'Amount', type: 'currency' }],
      rows: [['Deal Alpha', 100], ['Deal Beta', null]], droppedFields: [], total: 2,
    },
  };
  const go = (i: Partial<FinalAnswerInput>, rs = runs, lks: typeof lookup[] = [lookup]) =>
    composeAnswer({ ...base(), ...i }, rs, lks, 'en', 'IDR');

  it('fills @r2 placeholders from the second run, default from the first', () => {
    const a = go({ text: '{{total@r2:s!AMT2}} vs {{total:s!CDF1}}', report_ids: ['R1', 'R2'] });
    expect(a.text).toBe('Rp 4B vs Rp 8.5B');
    expect(a.sources.map((s) => s.reportId)).toEqual(['R1', 'R2']);
  });
  it('value placeholder reads the named run', () => {
    expect(go({ text: '{{value@r2:s!AMT2:west}}' }).text).toBe('Rp 3B');
  });
  it('unknown ref falls back to text', () => {
    const a = go({ text: '{{total@r3:s!CDF1}}' });
    expect(a.notes).toContain('text_fallback');
    expect(a.text).toContain('Revenue by Segment');
    expect(a.text).toContain('Pipeline by Region');
    expect(go({ text: '{{total@r3:s!CDF1}}' }, runs.slice(0, 1)).notes).toContain('text_fallback');
  });
  it('chart.ref builds the chart from that run', () => {
    const a = go({ chart: { type: 'bar', group_level: 0, aggregates: ['s!AMT2'], sort: 'desc', ref: 'r2' } });
    expect(a.chart?.categories).toEqual(['West', 'East']);
    expect(a.table.columns).toEqual(['Region', 'Pipeline']);
  });
  it('headline_ref picks the run for the headline', () => {
    expect(go({ headline_aggregate: 's!AMT2', headline_ref: 'r2' }).headline.formatted).toBe('Rp 4B');
  });
  it('records builds a table with column labels; count@q1 gives the row count', () => {
    const a = go({ records: ['q1'], text: 'Found {{count@q1}} deals: Deal Alpha.' });
    expect(a.records).toEqual([{ ref: 'q1', title: 'Opportunity', columns: ['Name', 'Amount'], rows: [['Deal Alpha', 100], ['Deal Beta', null]], idColumn: 0 }]);
    expect(a.text).toBe('Found 2 deals: Deal Alpha.');
    expect(go({ text: '{{count@q2}}' }).notes).toContain('text_fallback');
  });
  it('count@qN says "at least" when the lookup limit was reached', () => {
    const capped = { ref: 'q1', result: { ...lookup.result, limit: 2 } };
    expect(go({ records: ['q1'], text: 'Found {{count@q1}} deals.' }, runs, [capped]).text).toBe('Found at least 2 deals.');
    expect(composeAnswer({ ...base(), records: ['q1'], text: 'Ada {{count@q1}} deal.' }, runs, [capped], 'id', 'IDR').text).toBe('Ada setidaknya 2 deal.');
    const roomy = { ref: 'q1', result: { ...lookup.result, limit: 10 } };
    expect(go({ records: ['q1'], text: 'Found {{count@q1}} deals.' }, runs, [roomy]).text).toBe('Found 2 deals.');
  });
  it('a digit typed in text still falls back', () => {
    expect(go({ text: 'About 3 deals.' }).notes).toContain('text_fallback');
    expect(go({ text: 'Two million deals.' }).notes).toContain('text_fallback');
  });
  it('only the Name column and object label excuse digits in text', () => {
    const lk = {
      ref: 'q1',
      result: {
        object: 'Project__c', objectLabel: 'Project',
        columns: [{ field: 'Name', label: 'Name', type: 'string' }, { field: 'Description', label: 'Description', type: 'string' }],
        rows: [['Project 7 Renewal', 'Renew by 2026-12-01 for 9 sites']], droppedFields: [], total: 1,
      },
    };
    expect(go({ text: 'See Project 7 Renewal.' }, runs, [lk]).notes).not.toContain('text_fallback');
    expect(go({ text: 'Note: Renew by 2026-12-01 for 9 sites.' }, runs, [lk]).notes).toContain('text_fallback');
  });
  it('unknown headline_ref falls back to text; unknown chart.ref gives chart_fallback and the first run table', () => {
    expect(go({ headline_ref: 'r9' }).notes).toContain('text_fallback');
    const a = go({ chart: { type: 'bar', group_level: 0, aggregates: [AMT], sort: 'desc', ref: 'r9' } });
    expect(a.notes).toContain('chart_fallback');
    expect(a.chart).toBeNull();
    expect(a.table.columns).toEqual(['Segment', 'Amount']);
  });
  it('period@r2 and share@r2 read the second run', () => {
    expect(go({ text: 'In {{period@r2}}.' }).text).toBe('In this year.');
    expect(go({ text: '{{share@r2:s!AMT2:West}}' }).text).toBe('75%');
  });
  it("a second run's own group label excuses its digit, a stray digit does not", () => {
    const r3 = { ...result2, rows: [{ groups: [{ field: 'REGION', label: 'Region', value: 'Zone 5' }], values: { 's!AMT2': 1e9 } }] };
    const rs = [runs[0], { ref: 'r2', result: r3, info: info2 }];
    expect(go({ text: 'Zone 5 leads.' }, rs).notes).not.toContain('text_fallback');
    expect(go({ text: 'Zone 5 leads with 3 deals.' }, rs).notes).toContain('text_fallback');
  });
  it('parseFinalAnswer enforces report_ids 0-3 and records <= 3', () => {
    const ok = { report_ids: ['R1'], text: 'x', headline_aggregate: AMT, chart: null };
    expect(parseFinalAnswer({ ...ok, records: ['q1'], headline_ref: 'r1' })).not.toBeNull();
    // [] is a record-only answer; the orchestrator requires a records ref for it.
    expect(parseFinalAnswer({ ...ok, report_ids: [] })).not.toBeNull();
    expect(parseFinalAnswer({ ...ok, report_ids: ['a', 'b', 'c', 'd'] })).toBeNull();
    expect(parseFinalAnswer({ ...ok, records: ['a', 'b', 'c', 'd'] })).toBeNull();
  });
});

describe('leaksNumbers', () => {
  it('flags a number word and stray digits, allows FY2025, Q1-Q4 and digits inside a Report name', () => {
    expect(leaksNumbers(['About 5 million?'], [])).toBe(true);
    expect(leaksNumbers(['Ten percent more?'], [])).toBe(true);
    expect(leaksNumbers(['Do you mean FY2025?'], [])).toBe(false);
    expect(leaksNumbers(['Use Q3 or H1?'], [])).toBe(false);
    expect(leaksNumbers(['Use Revenue 2025 by Segment?', 'Pipeline 2024'], ['Revenue 2025 by Segment', ' Pipeline 2024 '])).toBe(false);
    expect(leaksNumbers(['Revenue 2026 by Segment'], ['Revenue 2025 by Segment'])).toBe(true);
  });
});

describe('analysis add-on', () => {
  // Same Report run twice: r1 this quarter (the chart run), r2 last quarter.
  const prevResult: GroupedResult = {
    ...result, fetchedAt: '2026-12-19T01:05:00Z',
    rows: [
      { groups: g('Connectivity', 'Data'), values: { [AMT]: 3.5e9, [UNQ]: 9 } },
      { groups: g('Connectivity', 'Voice'), values: { [AMT]: 1.5e9, [UNQ]: 6 } },
      { groups: g('Cloud', 'Hosting'), values: { [AMT]: 3e9, [UNQ]: 4 } },
    ],
    subtotals: [
      { groups: g('Connectivity'), values: { [AMT]: 5e9, [UNQ]: 14 } },
      { groups: g('Cloud'), values: { [AMT]: 3e9, [UNQ]: 4 } },
    ],
    grandTotal: { [AMT]: 8e9, [UNQ]: 18 },
    effective: { dateRange: 'LAST_FISCAL_QUARTER', filters: [] },
  };
  const two = [{ ref: 'r1', result, info }, { ref: 'r2', result: prevResult, info }];
  const go = (over: Partial<FinalAnswerInput>, locale: 'en' | 'id' = 'en', stats?: { analysisDropped: number }) =>
    plain(composeAnswer(base(over), two, [], locale, 'IDR', stats));
  const fill = (s: string, locale: 'en' | 'id' = 'en') => go({ text: s }, locale);

  it('marks a rise green-up and a fall red-down around diff and change; zero and gap are unmarked', () => {
    const raw = (s: string) => composeAnswer(base({ text: s }), two, [], 'en', 'IDR').text;
    expect(raw('{{change@r1,r2:s!CDF1}}')).toBe(`${TREND_UP}+6.3%${TREND_END}`);
    expect(raw('{{diff@r1,r2:s!CDF1:Cloud}}')).toBe(`${TREND_DOWN}-Rp 400M${TREND_END}`);
    expect(raw('{{diff@r1,r1:u!ACC}}')).toBe('0');
    expect(raw('{{gap@r1:s!CDF1:Cloud|Connectivity}}')).not.toMatch(/[\u0002-\u0004]/);
  });

  it('a trend mark typed by the model is removed, never shown as a colour', () => {
    const t = composeAnswer(base({ text: `\u0002up\u0004 {{change@r1,r2:s!CDF1}}` }), two, [], 'en', 'IDR').text;
    expect(t).toBe(`up ${TREND_UP}+6.3%${TREND_END}`);
  });

  it('diff: total and per group, signed, in the aggregate unit, en and id', () => {
    expect(fill('{{diff@r1,r2:s!CDF1}}').text).toBe('+Rp 500M');
    expect(fill('{{diff@r1,r2:s!CDF1}}', 'id').text).toBe('+Rp 500 jt');
    expect(fill('{{diff@r1,r2:s!CDF1:Cloud}}').text).toBe('-Rp 400M');
    expect(fill('{{diff@r1,r2:s!CDF1:Connectivity}}', 'id').text).toBe('+Rp 900 jt');
    expect(fill('{{diff@r1,r2:u!ACC}}').text).toBe('+2');
    expect(fill('{{diff@r1,r1:u!ACC}}').text).toBe('0');
  });
  it('change: percent with one decimal and sign, en and id', () => {
    expect(fill('{{change@r1,r2:s!CDF1}}').text).toBe('+6.3%');
    expect(fill('{{change@r1,r2:s!CDF1:Connectivity}}').text).toBe('+18.0%');
    expect(fill('{{change@r1,r2:s!CDF1:Cloud}}', 'id').text).toBe('-13,3%');
    expect(fill('{{change@r1,r2:u!ACC}}', 'id').text).toBe('+11,1%');
  });
  it('gap, avg, rank, topshare and groups within one run, en and id', () => {
    expect(fill('{{gap@r1:s!CDF1:Connectivity|Cloud}}').text).toBe('+Rp 3.3B');
    expect(fill('{{gap@r1:s!CDF1:Cloud|Connectivity}}', 'id').text).toBe('-Rp 3,3 M');
    expect(fill('{{avg@r1:s!CDF1}}').text).toBe('Rp 4.3B');
    expect(fill('{{avg@r1:s!CDF1}}', 'id').text).toBe('Rp 4,3 M');
    expect(fill('{{avg@r1:u!ACC}}').text).toBe('10');
    expect(fill('{{rank@r1:s!CDF1:Cloud}}').text).toBe('2 of 2');
    expect(fill('{{rank@r1:s!CDF1:connectivity}}', 'id').text).toBe('1 dari 2');
    expect(fill('{{topshare@r1:s!CDF1:1}}').text).toBe('69.4%');
    expect(fill('{{topshare@r1:s!CDF1:1}}', 'id').text).toBe('69,4%');
    expect(fill('{{groups@r1}}').text).toBe('2');
    expect(fill('{{groups}}').text).toBe('2');
  });
  it('new placeholders that cannot be computed fall back in text as today', () => {
    for (const text of [
      '{{diff@r1,r9:s!CDF1}}', '{{diff@r1,r2:s!NOPE}}', '{{change@r1,r2:s!CDF1:Nope}}', '{{gap@r1:s!CDF1:Cloud|Nope}}',
      '{{rank@r1:s!CDF1:Nope}}', '{{topshare@r1:u!ACC:1}}', '{{topshare@r1:s!CDF1:11}}', '{{topshare@r1:s!CDF1:0}}', '{{groups@r9}}',
    ]) expect(fill(text).notes, text).toContain('text_fallback');
    const zero: GroupedResult = { ...prevResult, grandTotal: { [AMT]: 0, [UNQ]: 0 } };
    const a = composeAnswer(base({ text: '{{change@r1,r2:s!CDF1}}' }), [two[0], { ref: 'r2', result: zero, info }], [], 'en', 'IDR');
    expect(a.notes).toContain('text_fallback');
  });

  it('fills insights and worth_checking from the run results', () => {
    const a = go({ analysis: {
      insights: [
        'Connectivity leads with {{share@r1:s!CDF1:Connectivity}}; Cloud is lowest.',
        'Cloud moved {{change@r1,r2:s!CDF1:Cloud}} ({{diff@r1,r2:s!CDF1:Cloud}}) against {{period@r2}}.',
      ],
      worth_checking: 'Why did Cloud fall while Connectivity grew?',
    } });
    expect(a.analysis).toEqual({
      insights: [
        'Connectivity leads with 69.4%; Cloud is lowest.',
        'Cloud moved -13.3% (-Rp 400M) against last fiscal quarter.',
      ],
      worthChecking: 'Why did Cloud fall while Connectivity grew?',
    });
  });
  it('a placeholder that cannot be computed drops only that insight (or worth_checking)', () => {
    const stats = { analysisDropped: 0 };
    const zero: GroupedResult = { ...prevResult, subtotals: [{ groups: g('Cloud'), values: { [AMT]: 0, [UNQ]: 0 } }, prevResult.subtotals[0]] };
    const a = composeAnswer(base({ analysis: {
      insights: ['Cloud changed {{change@r1,r2:s!CDF1:Cloud}}.', 'Unknown {{value@r1:s!CDF1:Nope}}.', 'Connectivity ranks {{rank@r1:s!CDF1:Connectivity}}.'],
      worth_checking: 'Look at {{value@r3:s!CDF1:Cloud}}.',
    } }), [two[0], { ref: 'r2', result: zero, info }], [], 'en', 'IDR', stats);
    expect(a.analysis).toEqual({ insights: ['Connectivity ranks 1 of 2.'] });
    expect(stats.analysisDropped).toBe(3);
    expect(a.notes).toEqual([]);
  });
  it('a digit or number word typed in an insight drops the whole analysis, text untouched', () => {
    for (const bad of ['Cloud fell by 3 points.', 'Cloud fell by ten percent.', 'Pendapatan naik lima juta.']) {
      const stats = { analysisDropped: 0 };
      const a = go({ analysis: { insights: ['Connectivity leads.', bad] } }, 'en', stats);
      expect(a.analysis, bad).toBeUndefined();
      expect(stats.analysisDropped).toBe(2);
      expect(a.text).toBe('Connectivity leads.');
      expect(a.notes).toEqual([]);
    }
    expect(go({ analysis: { insights: ['Connectivity leads.'], worth_checking: 'Check the 2 regions.' } }).analysis).toBeUndefined();
    // Allowed like text: Report names, group labels, Q1-Q4/FYxx.
    expect(go({ analysis: { insights: ['Revenue by Segment shows Connectivity ahead in Q4 FY26.'] } }).analysis?.insights).toHaveLength(1);
  });
  it('control characters cannot hide digits in an insight', () => {
    expect(go({ analysis: { insights: ['Cloud is \u00019\u0001 down.'] } }).analysis).toBeUndefined();
  });
  it('an empty or fully dropped analysis is omitted', () => {
    expect(go({ analysis: { insights: [] } }).analysis).toBeUndefined();
    expect(go({ analysis: { insights: ['{{value@r1:s!CDF1:Nope}}'] } }).analysis).toBeUndefined();
    expect('analysis' in go({})).toBe(false);
  });
  it('the Report (text, headline, chart, table, sources, records, follow-ups, notes) is identical with and without analysis', () => {
    const text = 'Total {{total@r1:s!CDF1}} vs {{total@r2:s!CDF1}}.';
    for (const locale of ['en', 'id'] as const) {
      const plain = go({ text }, locale);
      const withAnalysis = go({ text, analysis: { insights: ['Connectivity leads.', 'Bad 7.', '{{value@r1:s!CDF1:Nope}}'], worth_checking: 'Look at Cloud.' } }, locale);
      const { analysis, ...rest } = withAnalysis;
      expect(analysis).toBeUndefined(); // the digit drops it all
      expect(rest).toEqual(plain);
      const good = go({ text, analysis: { insights: ['Connectivity leads by {{gap@r1:s!CDF1:Connectivity|Cloud}}.'] } }, locale);
      const { analysis: a2, ...rest2 } = good;
      expect(a2?.insights).toHaveLength(1);
      expect(rest2).toEqual(plain);
    }
  });
  it('parseFinalAnswer accepts 4 records only when asked for the technical limit', () => {
    const ok = { report_ids: [], text: 't', headline_aggregate: '', chart: null, records: ['q1', 'q2', 'q3', 'q4'] };
    expect(parseFinalAnswer(ok)).toBeNull();
    expect(parseFinalAnswer(ok, 4)?.records).toEqual(['q1', 'q2', 'q3', 'q4']);
    expect(parseFinalAnswer({ ...ok, records: ['q1', 'q2', 'q3', 'q4', 'q5'] }, 4)).toBeNull();
  });

  it('parseFinalAnswer validates analysis limits', () => {
    const ok = { report_ids: ['R1'], text: 'x', headline_aggregate: AMT, chart: null };
    expect(parseFinalAnswer({ ...ok, analysis: { insights: ['a', 'b', 'c', 'd'], worth_checking: 'w' } })).not.toBeNull();
    expect(parseFinalAnswer({ ...ok, analysis: { insights: [] } })).not.toBeNull();
    expect(parseFinalAnswer({ ...ok, analysis: { insights: ['x'.repeat(300)], worth_checking: 'y'.repeat(200) } })).not.toBeNull();
    expect(parseFinalAnswer({ ...ok, analysis: { insights: ['a', 'b', 'c', 'd', 'e'] } })).toBeNull();
    expect(parseFinalAnswer({ ...ok, analysis: { insights: ['x'.repeat(301)] } })).toBeNull();
    expect(parseFinalAnswer({ ...ok, analysis: { insights: ['a'], worth_checking: 'y'.repeat(201) } })).toBeNull();
    expect(parseFinalAnswer({ ...ok, analysis: { insights: ['a'], extra: 1 } })).toBeNull();
    expect(parseFinalAnswer({ ...ok, analysis: {} })).toBeNull();
  });
});

describe('analysis placeholders refuse ambiguous groups', () => {
  const OWN: ReportInfo = {
    ...info, id: 'R9', name: 'Pipeline by Owner',
    groupings: [
      { field: 'REGION', label: 'Region', level: 0, axis: 'down' },
      { field: 'OWNER', label: 'Owner', level: 1, axis: 'down' },
    ],
  };
  const rg = (region: string, owner?: string) => [
    { field: 'REGION', label: 'Region', value: region },
    ...(owner ? [{ field: 'OWNER', label: 'Owner', value: owner }] : []),
  ];
  const mk = (rows: [string, string, number][], total: number): GroupedResult => ({
    ...result, reportId: 'R9', reportName: 'Pipeline by Owner',
    rows: rows.map(([r, o, v]) => ({ groups: rg(r, o), values: { [AMT]: v, [UNQ]: 1 } })),
    subtotals: [], grandTotal: { [AMT]: total, [UNQ]: rows.length },
  });
  const r1 = mk([['EMEA', 'Alice', 100], ['APAC', 'Alice', 50], ['APAC', 'Bob', 20]], 170);
  const r2 = mk([['APAC', 'Alice', 30], ['APAC', 'Bob', 10]], 40);
  const leaf = { type: 'bar' as const, group_level: 1, aggregates: [AMT], sort: 'desc' as const };
  const go = (text: string, extra: Partial<FinalAnswerInput> = {}, stats?: { analysisDropped: number }) =>
    plain(composeAnswer(base({ text, chart: leaf, ...extra }), [{ ref: 'r1', result: r1, info: OWN }, { ref: 'r2', result: r2, info: OWN }], [], 'en', 'IDR', stats));

  it('a name under several parents is uncomputable for diff, change, gap and rank', () => {
    for (const text of ['{{diff@r1,r2:s!CDF1:Alice}}', '{{change@r1,r2:s!CDF1:Alice}}', '{{gap@r1:s!CDF1:Alice|Bob}}', '{{gap@r1:s!CDF1:Bob|Alice}}', '{{rank@r1:s!CDF1:Alice}}']) {
      expect(go(text).notes, text).toContain('text_fallback');
    }
    expect(go('{{diff@r1,r2:s!CDF1:Bob}}').text).toBe('+Rp 10');
    expect(go('{{rank@r1:s!CDF1:Bob}}').text).toBe('3 of 3');
  });
  it('drops only the ambiguous insight; value keeps today\'s first-match behaviour', () => {
    const stats = { analysisDropped: 0 };
    const a = go('{{value@r1:s!CDF1:Alice}}', { analysis: { insights: ['Alice moved {{diff@r1,r2:s!CDF1:Alice}}.', 'Bob moved {{diff@r1,r2:s!CDF1:Bob}}.'] } }, stats);
    expect(a.text).toBe('Rp 100');
    expect(a.analysis).toEqual({ insights: ['Bob moved +Rp 10.'] });
    expect(stats.analysisDropped).toBe(1);
  });
});

describe('analysis fixes', () => {
  const run2 = (r: GroupedResult) => [{ ref: 'r1', result, info }, { ref: 'r2', result: r, info }];
  it('an unknown placeholder drops only its own insight, not the whole block', () => {
    const stats = { analysisDropped: 0 };
    const a = composeAnswer(base({ analysis: { insights: ['Median is {{median@r1:s!CDF1}}.', 'Connectivity leads.'] } }), run2(result), [], 'en', 'IDR', stats);
    expect(a.analysis).toEqual({ insights: ['Connectivity leads.'] });
    expect(stats.analysisDropped).toBe(1);
  });
  it('a difference that rounds to zero has no sign', () => {
    const near: GroupedResult = { ...result, grandTotal: { [AMT]: 8.5e9 - 0.01, [UNQ]: 20 } };
    expect(composeAnswer(base({ text: '{{diff@r1,r2:s!CDF1}}' }), run2(near), [], 'en', 'IDR').text).toBe('Rp 8.5B'.replace('8.5B', '0'));
    const tiny: GroupedResult = { ...result, grandTotal: { [AMT]: 8.5e9, [UNQ]: 20 - 0.01 } };
    expect(composeAnswer(base({ text: '{{diff@r1,r2:u!ACC}}' }), run2(tiny), [], 'en', 'IDR').text).toBe('0');
  });
  it('groups and rank "of N" both count rows with a value for the aggregate', () => {
    const r: GroupedResult = { ...result, subtotals: [
      { groups: g('Connectivity'), values: { [AMT]: 5.9e9, [UNQ]: 15 } },
      { groups: g('Cloud'), values: { [AMT]: null, [UNQ]: 5 } },
    ] };
    const c = (text: string) => composeAnswer(base({ text }), [{ ref: 'r1', result: r, info }], [], 'en', 'IDR').text;
    expect(c('{{groups@r1:s!CDF1}}')).toBe('1');
    expect(c('{{groups:u!ACC}}')).toBe('2');
    expect(c('{{groups@r1}}')).toBe('2');
    expect(c('{{rank@r1:s!CDF1:Connectivity}}')).toBe('1 of 1');
    expect(composeAnswer(base({ text: '{{groups@r1:s!NOPE}}' }), [{ ref: 'r1', result: r, info }], [], 'en', 'IDR').notes).toContain('text_fallback');
  });
});

describe('composeRecordAnswer', () => {
  const lk: Lookup = {
    ref: 'q1',
    result: {
      object: 'Order', objectLabel: 'Order', droppedFields: [], total: 10, limit: 10,
      columns: [{ field: 'Name', label: 'Name', type: 'string' }, { field: 'TotalAmount', label: 'Total', type: 'currency' }],
      rows: Array.from({ length: 10 }, (_, i) => [`Order SO-${i}`, 1000 + i]),
    },
  };
  const input = (text: string, records = ['q1']): FinalAnswerInput => ({ report_ids: [], text, headline_aggregate: '', chart: null, records });

  it('fills count placeholders and shows the records with an empty headline, chart, table and sources', () => {
    const a = composeRecordAnswer(input('Found {{count@q1}} orders, e.g. Order SO-1.'), [lk], 'en');
    expect(a.text).toBe('Found at least 10 orders, e.g. Order SO-1.');
    expect(a.headline).toEqual({ label: '', value: null, formatted: '' });
    expect(a.chart).toBeNull();
    expect(a.table).toEqual({ columns: [], rows: [] });
    expect(a.sources).toEqual([]);
    expect(a.followUps).toEqual([]);
    expect(a.notes).toEqual([]);
    expect(a.records).toHaveLength(1);
    expect(a.records[0]).toMatchObject({ ref: 'q1', title: 'Order', columns: ['Name', 'Total'] });
  });

  it('falls back when the text has a typed figure or an unknown placeholder', () => {
    for (const t of ['The total is 1000.', 'Total {{total:s!X}}', 'Two million in orders']) {
      const a = composeRecordAnswer(input(t), [lk], 'id');
      expect(a.text).toBe('Berikut data Salesforce yang ditemukan.');
      expect(a.notes).toEqual(['text_fallback']);
    }
    expect(composeRecordAnswer(input('1000'), [lk], 'en').text).toBe('Here are the Salesforce records found.');
  });
});

describe('record identifier column', () => {
  const mk = (fields: string[]): Lookup => ({
    ref: 'q1',
    result: {
      object: 'X', objectLabel: 'X', droppedFields: [], total: 1, limit: 10,
      columns: fields.map((f) => ({ field: f, label: f, type: 'string' as const })),
      rows: [fields.map(() => 'v')],
    },
  });
  const idx = (fields: string[]) => composeRecordAnswer({ report_ids: [], text: 'ok', headline_aggregate: '', chart: null, records: ['q1'] }, [mk(fields)], 'en').records[0].idColumn;
  it('picks Name, *Number or OrderReferenceNumber over column 0, else column 0', () => {
    expect(idx(['Status', 'OrderNumber', 'Name'])).toBe(1);
    expect(idx(['Status', 'Name'])).toBe(1);
    expect(idx(['Status', 'OrderReferenceNumber'])).toBe(1);
    expect(idx(['Status', 'Amount'])).toBe(0);
  });
});

describe('setup tables in buildRecords', () => {
  const cols = (labels: string[]) => labels.map((l) => ({ field: l, label: l, type: 'string' }));
  const lk = (over: Partial<Lookup>, labels: string[]): Lookup => ({
    ref: 'q1', ...over,
    result: { object: 'Quote', objectLabel: 'T', droppedFields: [], total: 1, columns: cols(labels), rows: [labels.map((l) => `${l}-v`)] },
  });
  const rec = (l: Lookup) => composeRecordAnswer({ report_ids: [], text: 'ok', headline_aggregate: '', chart: null, records: ['q1'] }, [l], 'en').records[0];
  it('object_map tables use the Related object column for context ids (M4)', () => {
    expect(rec(lk({ kind: 'object_map' }, ['Direction', 'Field', 'Related object', 'Relationship', 'Relationship name'])).idColumn).toBe(2);
  });
  it('a journey table gives no context ids (idColumn -1)', () => {
    expect(rec(lk({ kind: 'journey' }, ['Step', 'Status'])).idColumn).toBe(-1);
  });
  it('other setup tables give no context ids (idColumn -1) (M4)', () => {
    expect(rec(lk({ kind: 'setup' }, ['Name', 'Active'])).idColumn).toBe(-1);
  });
  it('keeps a table note for the screen (I2); record tables are unchanged', () => {
    expect(rec(lk({ kind: 'setup', note: 'not readable with your access' }, ['Name'])).note).toBe('not readable with your access');
    const plain = rec(lk({}, ['Status', 'Name']));
    expect(plain).toEqual({ ref: 'q1', title: 'T', columns: ['Status', 'Name'], rows: [['Status-v', 'Name-v']], idColumn: 1 });
  });
});

describe('record charts', () => {
  const mkLk = (rows: (string | number | null)[][], valueType = 'currency', valueLabel = 'Amount'): Lookup => ({
    ref: 'q1',
    result: {
      object: 'Quote', objectLabel: 'Quote', droppedFields: [], total: rows.length, limit: 50,
      columns: [{ field: 'Name', label: 'Name', type: 'string' }, { field: 'GrandTotal', label: valueLabel, type: valueType }],
      rows,
    },
  });
  const three = mkLk([['A', 10], ['B', 30], ['C', 20]]);
  const rc = (over: Record<string, unknown> = {}) => ({ ref: 'q1', label_column: 'Name', value_column: 'Amount', type: 'bar', ...over });
  const rec = (record_chart: unknown, lk: Lookup = three) =>
    composeRecordAnswer({ report_ids: [], text: 'Found {{count@q1}}.', headline_aggregate: '', chart: null, records: ['q1'], record_chart } as FinalAnswerInput, [lk], 'en');

  it('valid chart: bar, desc order, currency unit, chartFrom', () => {
    const a = rec(rc({ ref: 'Q1', label_column: ' name ', value_column: 'AMOUNT' }));
    expect(a.chart).toEqual({ type: 'bar', categories: ['B', 'C', 'A'], series: [{ key: 'GrandTotal', name: 'Amount', data: [30, 20, 10] }], unit: 'currency' });
    expect(a.chartFrom).toEqual({ records: 3 });
  });
  it('top_n and the default 10', () => {
    expect(rec(rc({ top_n: 2 })).chart?.categories).toEqual(['B', 'C']);
    expect(rec(rc({ type: 'pie' })).chart?.type).toBe('pie');
    const big = mkLk(Array.from({ length: 25 }, (_, i) => [`N${i}`, i]), 'double');
    const a = rec(rc(), big);
    expect(a.chart?.categories).toHaveLength(10);
    expect(a.chart?.unit).toBe('number');
    expect(a.chartFrom).toEqual({ records: 10 });
  });
  it('empty label becomes a dash; null values are skipped', () => {
    expect(rec(rc(), mkLk([['', 5], ['X', null]])).chart?.categories).toEqual(['—']);
  });
  it('no chart for mixed values, all nulls, missing column or unknown ref', () => {
    for (const [r, lk] of [
      [rc(), mkLk([['A', 1], ['B', 'n/a']])],
      [rc(), mkLk([['A', null], ['B', null]])],
      [rc({ value_column: 'Nope' }), three],
      [rc({ label_column: 'Nope' }), three],
      [rc({ ref: 'q9' }), three],
    ] as const) {
      const a = rec(r, lk);
      expect(a.chart).toBeNull();
      expect(a.chartFrom).toBeUndefined();
      expect(a.notes).toEqual([]);
      expect(a.records).toHaveLength(1);
    }
  });
  it('pie with a negative value gives no chart; bar keeps it', () => {
    const neg = mkLk([['A', 10], ['B', -5]]);
    expect(rec(rc({ type: 'pie' }), neg).chart).toBeNull();
    expect(rec(rc({ type: 'bar' }), neg).chart?.categories).toEqual(['A', 'B']);
  });
  it('no chart when its ref is not among the shown records', () => {
    const a = composeRecordAnswer({ report_ids: [], text: 'x {{count@q1}}', headline_aggregate: '', chart: null, records: ['q2'], record_chart: rc() } as FinalAnswerInput, [three, { ...three, ref: 'q2' }], 'en');
    expect(a.chart).toBeNull();
    expect(a.chartFrom).toBeUndefined();
    const b = composeAnswer({ ...base({ chart: null }), records: [], record_chart: rc() } as FinalAnswerInput, [{ ref: 'r1', result, info }], [three], 'en', 'IDR');
    expect(b.chart).toBeNull();
  });
  it('a Report chart wins over a record chart', () => {
    const a = composeAnswer({ ...base(), records: ['q1'], record_chart: rc() } as FinalAnswerInput, [{ ref: 'r1', result, info }], [three], 'en', 'IDR');
    expect(a.chart?.categories).toContain('Connectivity');
    expect(a.chartFrom).toBeUndefined();
  });
  it('a Report answer without a Report chart uses the record chart', () => {
    const a = composeAnswer({ ...base({ chart: null }), records: ['q1'], record_chart: rc() } as FinalAnswerInput, [{ ref: 'r1', result, info }], [three], 'en', 'IDR');
    expect(a.chart?.categories).toEqual(['B', 'C', 'A']);
    expect(a.chartFrom).toEqual({ records: 3 });
  });
  it('schema rejects top_n 21 and type line', () => {
    const ok = { report_ids: [], text: 't', headline_aggregate: '', chart: null, records: ['q1'] };
    expect(parseFinalAnswer({ ...ok, record_chart: rc() })).not.toBeNull();
    expect(parseFinalAnswer({ ...ok, record_chart: rc({ top_n: 21 }) })).toBeNull();
    expect(parseFinalAnswer({ ...ok, record_chart: rc({ type: 'line' }) })).toBeNull();
  });
});
