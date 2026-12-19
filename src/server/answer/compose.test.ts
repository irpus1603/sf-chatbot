import { describe, expect, it } from 'vitest';
import type { GroupedResult, ReportInfo } from '@/server/types';
import { shapeFactMap } from '@/server/sf/runReport';
import { composeAnswer, formatValue, parseFinalAnswer, type FinalAnswerInput } from './compose';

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
  report_id: 'R1', text: 'Connectivity leads.', headline_aggregate: AMT,
  chart: { type: 'bar', group_level: 0, aggregates: [AMT], sort: 'desc' }, ...over,
});
const compose = (i: FinalAnswerInput, locale: 'en' | 'id' = 'en', r = result, inf = info) =>
  composeAnswer(i, r, inf, locale, 'IDR');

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
    for (const text of ['See {{revenue}} now', 'Is {{avg:s!CDF1}}', 'Total {{total:s!CDF1']) {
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
    expect(compose(base({ chart: { type: 'pie', group_level: 0, aggregates: [AMT], sort: 'desc', top_n: 8 } }), 'en', many).chart?.categories.length).toBe(8);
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
    expect(compose(base()).source).toEqual({
      reportId: 'R1', reportName: 'Revenue by Segment', url: info.url, period: 'This Fiscal Quarter',
      filters: ['Region equals West'], fetchedAt: '2026-12-19T01:00:00Z',
    });
  });
  it('follow-ups: previous period, drill, table; no drill at deepest level', () => {
    const f = compose(base()).followUps;
    expect(f.map((x) => x.label)).toEqual(['Same, previous period', 'Drill into Product', 'Show as table']);
    const deep = compose(base({ chart: { type: 'bar', group_level: 1, aggregates: [AMT], sort: 'desc' } })).followUps;
    expect(deep.map((x) => x.label)).toEqual(['Same, previous period', 'Show as table']);
    expect(compose(base(), 'id').followUps[0].label).toBe('Periode sebelumnya, sama');
    const noDate = compose(base(), 'en', result, { ...info, dateFilter: null }).followUps;
    expect(noDate.map((x) => x.label)).not.toContain('Same, previous period');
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
  const ok = { report_id: 'R1', text: 'hi', headline_aggregate: AMT, chart: { type: 'bar', group_level: 0, aggregates: [AMT], sort: 'desc', top_n: 5 } };
  it('accepts valid input and null chart', () => {
    expect(parseFinalAnswer(ok)).toEqual(ok);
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
