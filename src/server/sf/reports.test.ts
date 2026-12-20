import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import { AppError, type UserCtx } from '@/server/types';
import summary from './__fixtures__/describe-summary.json';
import matrix from './__fixtures__/describe-matrix.json';

vi.mock('./cli', () => ({ runSf: vi.fn() }));
import { runSf } from './cli';
vi.mock('@/server/catalog/store', async (orig) => ({ ...(await orig<typeof import('@/server/catalog/store')>()), readCatalog: vi.fn() }));
import { readCatalog, type Catalog } from '@/server/catalog/store';
import { clearReportCache, describeReport, describeReportRaw, isAllowedReport, listReports, listReportsForAdmin, resolveAllowedReport } from './reports';

const cfg = { sfApiVersion: 'v62.0', chatbotFolders: ['AI Chatbot'] } as unknown as Config;
const ctx: UserCtx = { userId: 'u1', instanceUrl: 'https://example.my.salesforce.com', accessToken: 't' };
const ID = '00OMS000000DluJ2AS';
const run = vi.mocked(runSf);

const withFormat = (format: string) => ({
  ...summary,
  reportMetadata: { ...summary.reportMetadata, reportFormat: format },
});

function fake(opts: { describes?: Record<string, unknown>; records?: unknown[] } = {}) {
  const describes = opts.describes ?? { [ID]: summary };
  const records = opts.records ?? [
    { Id: ID, Name: 'Revenue per Detail Service', Description: 'd', FolderName: 'AI Chatbot', Format: 'Summary' },
  ];
  run.mockImplementation(async (_c, _x, args) => {
    if (args[0] === 'data') return { records };
    const id = args[3].split('/')[6];
    const v = describes[id];
    if (v instanceof Error) throw v;
    return v;
  });
}

const ID2 = '00OMS000000DluK2AS';
const entry = (e: Partial<Catalog['reports'][string]>) => ({ enabled: true, notes: '', added: false, updatedAt: 1, updatedBy: 'a', ...e });
const setCatalog = (reports: Catalog['reports']) =>
  vi.mocked(readCatalog).mockResolvedValue({ version: 1, reports, skills: {}, records: { objects: {} } });

beforeEach(() => { run.mockReset(); clearReportCache(); setCatalog({}); });
afterEach(() => vi.useRealTimers());

describe('describeReport', () => {
  it('maps a summary report', async () => {
    fake();
    const r = await describeReport(cfg, ctx, ID, 'AI Chatbot');
    expect(r).toMatchObject({
      id: ID, name: 'Revenue per Detail Service', folder: 'AI Chatbot', format: 'SUMMARY', supported: true,
      url: `https://example.my.salesforce.com/lightning/r/Report/${ID}/view`,
    });
    expect(r.groupings).toEqual([
      { field: 'OrderItem.Product2.Name', label: 'Product: Product Offer', level: 0, axis: 'down' },
    ]);
    expect(r.aggregates).toContainEqual({
      key: 's!OrderItem.vlocity_cmt__EffectiveRecurringTotal__c',
      label: 'Sum of Effective Recurring Total', dataType: 'currency', uniqueCount: false,
    });
    expect(r.aggregates).toContainEqual({ key: 'RowCount', label: 'Record Count', dataType: 'int', uniqueCount: false });
    expect(r.dateFilter).toEqual({
      column: 'Quote.Opportunity.CloseDate', label: 'Quote.Opportunity.CloseDate', defaultLiteral: 'THIS_FISCAL_QUARTER',
    });
    const fields = r.filterableFields.map((f) => f.field);
    expect(fields).toContain('Order.OrderNumber');
    expect(fields).toContain('OrderItem.Product2.Name');
    expect(new Set(fields).size).toBe(fields.length);
  });

  it('marks u! aggregates as unique counts', async () => {
    const m = structuredClone(summary);
    m.reportMetadata.aggregates = ['u!Order.OrderNumber'];
    fake({ describes: { [ID]: m } });
    const r = await describeReport(cfg, ctx, ID);
    expect(r.aggregates[0]).toMatchObject({ key: 'u!Order.OrderNumber', uniqueCount: true });
  });

  it('maps matrix groupings across, and null date filter / CUSTOM literal', async () => {
    const m = structuredClone(matrix) as unknown as typeof summary;
    delete (m.reportMetadata as { standardDateFilter?: unknown }).standardDateFilter;
    fake({ describes: { [ID]: m } });
    const r = await describeReport(cfg, ctx, ID);
    expect(r.format).toBe('MATRIX');
    expect(r.groupings.map((g) => [g.field, g.axis, g.level])).toEqual([
      ['OrderItem.Product2.Name', 'down', 0], ['Quote.RecordType', 'across', 0],
    ]);
    expect(r.dateFilter).toBeNull();
    clearReportCache();
    const c = structuredClone(summary);
    c.reportMetadata.standardDateFilter.durationValue = 'CUSTOM';
    fake({ describes: { [ID]: c } });
    expect((await describeReport(cfg, ctx, ID)).dateFilter?.defaultLiteral).toBeNull();
  });

  it.each(['MULTI_BLOCK', 'TABULAR'])('%s is unsupported', async (f) => {
    fake({ describes: { [ID]: withFormat(f) } });
    const r = await describeReport(cfg, ctx, ID);
    expect(r.format).toBe(f);
    expect(r.supported).toBe(false);
  });

  it('calls the describe endpoint raw', async () => {
    fake();
    await describeReport(cfg, ctx, ID);
    expect(run).toHaveBeenCalledWith(
      cfg, ctx, ['api', 'request', 'rest', `/services/data/v62.0/analytics/reports/${ID}/describe`], { raw: true },
    );
  });
});

describe('listReports', () => {
  it('escapes folder names in the SOQL', async () => {
    fake({ records: [] });
    await listReports({ ...cfg, chatbotFolders: ["O'Brien", 'a\\b'] } as Config, ctx);
    const q = run.mock.calls[0][2][3];
    expect(q).toContain("'O\\'Brien'");
    expect(q).toContain("'a\\\\b'");
    expect(q).toMatch(/^SELECT Id, Name, Description, FolderName, Format FROM Report WHERE FolderName IN \(.*\) ORDER BY Name$/);
  });

  it('describes each report with the folder from the query', async () => {
    fake();
    const l = await listReports(cfg, ctx);
    expect(l).toHaveLength(1);
    expect(l[0].folder).toBe('AI Chatbot');
  });

  it('skips reports the user cannot access, propagates other errors', async () => {
    const records = [
      { Id: ID, Name: 'A', Description: null, FolderName: 'F', Format: 'Summary' },
      { Id: '00OMS000000DluK2AS', Name: 'B', Description: null, FolderName: 'F', Format: 'Summary' },
    ];
    fake({ records, describes: { [ID]: summary, '00OMS000000DluK2AS': new AppError('NO_ACCESS', 'no') } });
    expect((await listReports(cfg, ctx)).map((r) => r.id)).toEqual([ID]);
    clearReportCache();
    fake({ records, describes: { [ID]: summary, '00OMS000000DluK2AS': new AppError('SF_UNAVAILABLE', 'down') } });
    await expect(listReports(cfg, ctx)).rejects.toMatchObject({ code: 'SF_UNAVAILABLE' });
  });

  it('describes at most 4 at a time', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `00OMS00000000${String(i).padStart(2, '0')}AAA`);
    let active = 0; let peak = 0;
    run.mockImplementation(async (_c, _x, args) => {
      if (args[0] === 'data') return { records: ids.map((Id) => ({ Id, Name: Id, Description: '', FolderName: 'F', Format: 'Summary' })) };
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return summary;
    });
    expect(await listReports(cfg, ctx)).toHaveLength(10);
    expect(peak).toBe(4);
  });

  it('caches for 300 s per user, then refetches', async () => {
    vi.useFakeTimers();
    fake();
    await listReports(cfg, ctx);
    const n = run.mock.calls.length;
    await listReports(cfg, ctx);
    expect(run.mock.calls.length).toBe(n);
    await listReports(cfg, { ...ctx, userId: 'u2' });
    expect(run.mock.calls.length).toBe(n * 2);
    vi.advanceTimersByTime(301_000);
    await listReports(cfg, ctx);
    expect(run.mock.calls.length).toBe(n * 3);
  });
});

describe('catalog-aware listing', () => {
  it('hides a disabled folder Report; resolveAllowedReport returns null for it; admin list keeps it', async () => {
    fake();
    setCatalog({ [ID.slice(0, 15)]: entry({ enabled: false, notes: 'old' }) });
    expect(await listReports(cfg, ctx)).toEqual([]);
    expect(await resolveAllowedReport(cfg, ctx, ID)).toBeNull();
    const admin = await listReportsForAdmin(cfg, ctx);
    expect(admin).toHaveLength(1);
    expect(admin[0]).toMatchObject({ id: ID, enabled: false, notes: 'old', added: false });
  });

  it('merges notes and defaults a missing entry to enabled, no notes, not added', async () => {
    fake();
    expect(await listReports(cfg, ctx)).toMatchObject([{ id: ID, notes: '', added: false }]);
    setCatalog({ [ID.slice(0, 15)]: entry({ notes: 'use for revenue' }) });
    const l = await listReports(cfg, ctx);
    expect(l[0].notes).toBe('use for revenue');
    expect('enabled' in l[0]).toBe(false);
    expect((await listReportsForAdmin(cfg, ctx))[0].enabled).toBe(true);
  });

  it('includes an added Report from outside the folder, with notes', async () => {
    fake({ describes: { [ID]: summary, [ID2.slice(0, 15)]: { ...summary, reportMetadata: { ...summary.reportMetadata, id: ID2, name: 'Extra' } } } });
    setCatalog({ [ID2.slice(0, 15)]: entry({ added: true, notes: 'extra notes' }) });
    const l = await listReports(cfg, ctx);
    expect(l.map((r) => r.id)).toEqual([ID, ID2]);
    expect(l[1]).toMatchObject({ name: 'Extra', notes: 'extra notes', added: true, folder: '' });
  });

  it('skips an added Report the user cannot open', async () => {
    fake({ describes: { [ID]: summary, [ID2.slice(0, 15)]: new AppError('NO_ACCESS', 'no') } });
    setCatalog({ [ID2.slice(0, 15)]: entry({ added: true }) });
    expect((await listReports(cfg, ctx)).map((r) => r.id)).toEqual([ID]);
  });

  it('shows flag and notes changes at once despite the per-user cache', async () => {
    fake();
    expect(await listReports(cfg, ctx)).toHaveLength(1);
    setCatalog({ [ID.slice(0, 15)]: entry({ enabled: false }) });
    expect(await listReports(cfg, ctx)).toEqual([]);
  });

  it('refetches when the set of added Reports changes', async () => {
    fake({ describes: { [ID]: summary, [ID2.slice(0, 15)]: { ...summary, reportMetadata: { ...summary.reportMetadata, id: ID2 } } } });
    expect(await listReports(cfg, ctx)).toHaveLength(1);
    setCatalog({ [ID2.slice(0, 15)]: entry({ added: true }) });
    expect(await listReports(cfg, ctx)).toHaveLength(2);
  });
});

describe('isAllowedReport', () => {
  it('accepts listed 15- and 18-char ids, rejects others', async () => {
    fake();
    expect(await isAllowedReport(cfg, ctx, ID)).toBe(true);
    expect(await isAllowedReport(cfg, ctx, ID.slice(0, 15))).toBe(true);
    expect(await isAllowedReport(cfg, ctx, '00OXX0000000000AAA')).toBe(false);
    expect(await isAllowedReport(cfg, ctx, '')).toBe(false);
  });

  it('rejects malformed ids', async () => {
    fake();
    const p = ID.slice(0, 15);
    for (const bad of [`${p}/../../sobjects/x`, `${p}?x=1`, `${p}..`, `${p} AA`, ID + 'A', ID.slice(0, 16), ID.slice(0, 17), `${ID}AB`]) {
      expect(await isAllowedReport(cfg, ctx, bad)).toBe(false);
    }
  });

  it('resolves to the listed canonical report', async () => {
    fake();
    expect((await resolveAllowedReport(cfg, ctx, ID.slice(0, 15)))?.id).toBe(ID);
    expect(await resolveAllowedReport(cfg, ctx, 'bad/id')).toBeNull();
  });

  it('describeReportRaw with a bad id makes no runSf call', async () => {
    fake();
    await expect(describeReportRaw(cfg, ctx, `${ID.slice(0, 15)}/../x`)).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    await expect(describeReport(cfg, ctx, 'x?y')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(run).not.toHaveBeenCalled();
  });
});
