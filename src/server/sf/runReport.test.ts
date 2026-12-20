import fs from 'node:fs';
import os from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import { AppError, type ReportInfo, type UserCtx } from '@/server/types';
import summary from './__fixtures__/describe-summary.json';

vi.mock('./cli', () => ({ runSf: vi.fn(), userHome: vi.fn() }));
vi.mock('./reports', () => ({ describeReportRaw: vi.fn(), resolveAllowedReport: vi.fn() }));
import { runSf, userHome } from './cli';
import { describeReportRaw, resolveAllowedReport } from './reports';
import { buildRunBody, runReport, shapeFactMap } from './runReport';

const cfg = { sfApiVersion: 'v62.0' } as unknown as Config;
const ctx: UserCtx = { userId: 'u1', instanceUrl: 'https://example.my.salesforce.com', accessToken: 't' };
const ID = '00OMS000000DluJ2AS';

const info = (over: Partial<ReportInfo> = {}): ReportInfo => ({
  id: ID, name: 'Report A', description: '', folder: 'F', format: 'SUMMARY', supported: true,
  groupings: [
    { field: 'G1', label: 'Service', level: 0, axis: 'down' },
    { field: 'G2', label: 'Detail Service', level: 1, axis: 'down' },
  ],
  aggregates: [{ key: 's!CDF1', label: 'Amount', dataType: 'currency', uniqueCount: false }, { key: 'RowCount', label: 'Count', dataType: 'int', uniqueCount: false }],
  dateFilter: { column: 'Quote.Opportunity.CloseDate', label: 'Close Date', defaultLiteral: 'THIS_FISCAL_QUARTER' },
  filterableFields: [{ field: 'Order.OrderNumber', label: 'Order Number', dataType: 'string' }],
  url: 'https://example.my.salesforce.com/lightning/r/Report/x/view',
  notes: '', added: false,
  ...over,
});
const fm = (a: number, c = 1) => ({ aggregates: [{ value: a }, { value: c }] });

const summaryRun = {
  groupingsDown: { groupings: [
    { key: '0', label: 'Service A', groupings: [{ key: '0_0', label: 'Detail 1' }, { key: '0_1', label: 'Detail 2' }] },
    { key: '1', label: 'Service B', groupings: [{ key: '1_0', label: 'Detail 3' }, { key: '1_1', label: 'Detail 4' }] },
  ] },
  factMap: {
    'T!T': fm(300), '0!T': fm(150), '1!T': fm(150),
    '0_0!T': fm(100), '0_1!T': fm(50), '1_0!T': fm(75), '1_1!T': fm(75),
  },
};
summaryRun.factMap['T!T'] = { aggregates: [{ value: 300 }, { value: 4 }] };

describe('buildRunBody', () => {
  const d = summary as any;
  const md = (b: any) => b.reportMetadata;

  it('overrides the date literal, keeping the column', () => {
    const b = md(buildRunBody(d, info(), { literal: 'LAST_FISCAL_QUARTER' }));
    expect(b.standardDateFilter.durationValue).toBe('LAST_FISCAL_QUARTER');
    expect(b.standardDateFilter.column).toBe('Quote.Opportunity.CloseDate');
    expect(b.standardDateFilter.startDate).toBeNull();
    expect(b.standardDateFilter.endDate).toBeNull();
  });

  it('sets CUSTOM for start/end and validates it', () => {
    const b = md(buildRunBody(d, info(), { start: '2026-01-01', end: '2026-03-31' }));
    expect(b.standardDateFilter).toMatchObject({ durationValue: 'CUSTOM', startDate: '2026-01-01', endDate: '2026-03-31' });
    for (const r of [{ start: '2026-04-01', end: '2026-03-31' }, { start: '2026-1-1', end: '2026-03-31' }, { start: '2026-02-30', end: '2026-03-31' }]) {
      expect(() => buildRunBody(d, info(), r)).toThrow(expect.objectContaining({ code: 'INVALID_TOOL_INPUT' }));
    }
  });

  it('rejects a range when the report has no date filter', () => {
    expect(() => buildRunBody(d, info({ dateFilter: null }), { literal: 'THIS_YEAR' }))
      .toThrow(expect.objectContaining({ code: 'INVALID_TOOL_INPUT' }));
  });

  it('appends filters after the originals, in order', () => {
    const b = md(buildRunBody(d, info(), undefined, [{ field: 'Order.OrderNumber', operator: 'equals', value: 'X1' }]));
    expect(b.reportFilters).toHaveLength(4);
    expect(b.reportFilters.slice(0, 3)).toEqual(d.reportMetadata.reportFilters);
    expect(b.reportFilters[3]).toEqual({ column: 'Order.OrderNumber', operator: 'equals', value: 'X1' });
  });

  it('extends the boolean filter, and leaves an empty one alone', () => {
    const f = [{ field: 'Order.OrderNumber', operator: 'equals' as const, value: 'X1' }];
    const withBool = { reportMetadata: { ...d.reportMetadata, reportBooleanFilter: '1 AND (2 OR 3)' } };
    expect(md(buildRunBody(withBool, info(), undefined, f)).reportBooleanFilter).toBe('(1 AND (2 OR 3)) AND 4');
    expect(md(buildRunBody({ reportMetadata: { ...d.reportMetadata, reportBooleanFilter: '' } }, info(), undefined, f)).reportBooleanFilter).toBe('');
    expect(md(buildRunBody(d, info(), undefined, f)).reportBooleanFilter).toBeNull();
  });

  it('rejects unknown fields, bad operators, long values and too many filters', () => {
    const ok = { field: 'Order.OrderNumber', operator: 'equals' as const, value: 'v' };
    const code = expect.objectContaining({ code: 'INVALID_TOOL_INPUT' });
    expect(() => buildRunBody(d, info(), undefined, [{ ...ok, field: 'Other.Field' }])).toThrow(code);
    expect(() => buildRunBody(d, info(), undefined, [{ ...ok, operator: 'startsWith' as any }])).toThrow(code);
    expect(() => buildRunBody(d, info(), undefined, [{ ...ok, value: 'x'.repeat(201) }])).toThrow(code);
    expect(() => buildRunBody(d, info(), undefined, Array(6).fill(ok))).toThrow(code);
  });
});

describe('shapeFactMap', () => {
  it('shapes a two-level summary', () => {
    const r = shapeFactMap(summaryRun, info(), '2026-12-19T00:00:00.000Z');
    expect(r.rows).toHaveLength(4);
    expect(r.subtotals).toHaveLength(2);
    expect(r.grandTotal['s!CDF1']).toBe(300);
    expect(r.rows[0]).toEqual({
      groups: [{ field: 'G1', label: 'Service A', value: 'Service A' }, { field: 'G2', label: 'Detail 1', value: 'Detail 1' }],
      values: { 's!CDF1': 100, RowCount: 1 },
    });
    expect(r.subtotals[0].groups).toHaveLength(1);
    expect(r.fetchedAt).toBe('2026-12-19T00:00:00.000Z');
  });

  it('maps missing or non-numeric aggregate values to null', () => {
    const run = { groupingsDown: { groupings: [{ key: '0', label: 'S' }] }, factMap: { '0!T': { aggregates: [{ value: '5' }] }, 'T!T': { aggregates: [] } } };
    const r = shapeFactMap(run, info({ groupings: [info().groupings[0]] }), 'x');
    expect(r.rows[0].values).toEqual({ 's!CDF1': null, RowCount: null });
    expect(r.grandTotal).toEqual({ 's!CDF1': null, RowCount: null });
  });

  it('shapes a 2x2 matrix', () => {
    const run = {
      groupingsDown: { groupings: [{ key: '0', label: 'Service A' }, { key: '1', label: 'Service B' }] },
      groupingsAcross: { groupings: [{ key: '0', label: 'Q1' }, { key: '1', label: 'Q2' }] },
      factMap: { '0!0': fm(1), '0!1': fm(2), '1!0': fm(3), '1!1': fm(4), 'T!T': fm(10) },
    };
    const m = info({
      format: 'MATRIX',
      groupings: [
        { field: 'G1', label: 'Service', level: 0, axis: 'down' },
        { field: 'A1', label: 'Quarter', level: 0, axis: 'across' },
      ],
    });
    const r = shapeFactMap(run, m, 'x');
    expect(r.rows).toHaveLength(4);
    expect(r.rows.every((x) => x.groups.length === 2)).toBe(true);
    expect(r.rows[1].groups.map((g) => g.field)).toEqual(['G1', 'A1']);
    expect(r.rows[1].values['s!CDF1']).toBe(2);
  });

  it('matrix emits each down-leaf total as a subtotal with the full down path', () => {
    const run = {
      groupingsDown: { groupings: [{ key: '0', label: 'Service A' }, { key: '1', label: 'Service B' }] },
      groupingsAcross: { groupings: [{ key: '0', label: 'Q1' }, { key: '1', label: 'Q2' }] },
      factMap: { '0!0': fm(1), '0!1': fm(2), '1!0': fm(3), '1!1': fm(4), '0!T': fm(3), '1!T': fm(7), 'T!T': fm(10) },
    };
    const m = info({ format: 'MATRIX', groupings: [
      { field: 'G1', label: 'Service', level: 0, axis: 'down' },
      { field: 'A1', label: 'Quarter', level: 0, axis: 'across' },
    ] });
    const r = shapeFactMap(run, m, 'x');
    expect(r.subtotals.map((x) => [x.groups.map((g) => g.value), x.values['s!CDF1']])).toEqual([[['Service A'], 3], [['Service B'], 7]]);
  });

  it('throws NO_DATA when there are no groupings', () => {
    expect(() => shapeFactMap({ groupingsDown: { groupings: [] }, factMap: { 'T!T': fm(0) } }, info(), 'x'))
      .toThrow(expect.objectContaining({ code: 'NO_DATA' }));
  });
});

describe('runReport', () => {
  beforeEach(() => {
    vi.mocked(runSf).mockReset();
    vi.mocked(resolveAllowedReport).mockReset();
    vi.mocked(describeReportRaw).mockReset().mockResolvedValue(summary);
    vi.mocked(userHome).mockReset().mockImplementation(async () => fs.mkdtempSync(`${os.tmpdir()}/rr-`));
  });

  it('throws NO_ACCESS without running when the id is not allowed', async () => {
    vi.mocked(resolveAllowedReport).mockResolvedValue(null);
    await expect(runReport(cfg, ctx, ID)).rejects.toMatchObject({ code: 'NO_ACCESS' });
    expect(runSf).not.toHaveBeenCalled();
  });

  it('posts a body file, deletes it, and returns effective labels', async () => {
    vi.mocked(resolveAllowedReport).mockResolvedValue(info());
    let bodyPath = ''; let sent: any;
    vi.mocked(runSf).mockImplementation(async (_c, _x, args) => {
      expect(args.slice(0, 3)).toEqual(['api', 'request', 'rest']);
      expect(args[3]).toBe(`/services/data/v62.0/analytics/reports/${ID}?includeDetails=false`);
      expect(args.slice(4, 6)).toEqual(['--method', 'POST']);
      bodyPath = args[7].slice(1);
      expect(args[7].startsWith('@')).toBe(true);
      sent = JSON.parse(fs.readFileSync(bodyPath, 'utf8'));
      return summaryRun;
    });
    const r = await runReport(cfg, ctx, ID, { literal: 'LAST_FISCAL_QUARTER' },
      [{ field: 'Order.OrderNumber', operator: 'equals', value: 'SECRET-VALUE' }]);
    expect(sent.reportMetadata.reportFilters).toHaveLength(4);
    expect(fs.existsSync(bodyPath)).toBe(false);
    expect(vi.mocked(runSf).mock.calls[0][2].join(' ')).not.toContain('SECRET-VALUE');
    expect(r.effective.dateRange).toBe('LAST_FISCAL_QUARTER');
    expect(r.effective.filters).toHaveLength(4);
    expect(r.effective.filters[3]).toBe('Order Number equals SECRET-VALUE');
    expect(r.rows).toHaveLength(4);
  });

  it('uses the report own date range when no override', async () => {
    vi.mocked(resolveAllowedReport).mockResolvedValue(info());
    vi.mocked(runSf).mockResolvedValue(summaryRun);
    expect((await runReport(cfg, ctx, ID)).effective.dateRange).toBe('THIS_FISCAL_QUARTER');
  });

  it('propagates NO_ACCESS from sf and still deletes the file', async () => {
    vi.mocked(resolveAllowedReport).mockResolvedValue(info());
    let p = '';
    vi.mocked(runSf).mockImplementation(async (_c, _x, args) => {
      p = args[7].slice(1);
      throw new AppError('NO_ACCESS', 'no', { code: 'INSUFFICIENT_ACCESS' });
    });
    await expect(runReport(cfg, ctx, ID)).rejects.toMatchObject({ code: 'NO_ACCESS' });
    expect(fs.existsSync(p)).toBe(false);
  });
});
