import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import { AppError, type UserCtx } from '@/server/types';

vi.mock('./cli', () => ({ runSf: vi.fn() }));
vi.mock('@/server/catalog/store', () => ({ readCatalog: vi.fn() }));
import { runSf } from './cli';
import { readCatalog } from '@/server/catalog/store';
import { buildSoql, clearRecordCache, lookupRecords } from './records';

const cfg = { sfApiVersion: 'v62.0' } as Config;
const ctx: UserCtx = { userId: 'u1', instanceUrl: 'https://x', accessToken: 't' };
const allowed = { fields: ['Name', 'Amount', 'CloseDate', 'IsWon', 'Secret__c'] };
const readable = new Set(['Name', 'Amount', 'CloseDate', 'IsWon']);
const types = { Name: 'string', Amount: 'currency', CloseDate: 'date', IsWon: 'boolean' };
const build = (i: Partial<Parameters<typeof buildSoql>[0]>) =>
  buildSoql({ object: 'Opportunity', fields: ['Name'], ...i }, allowed, readable, types);
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as AppError).code; } return 'none'; };

describe('buildSoql', () => {
  it('builds an exact query', () => {
    expect(build({
      fields: ['Name', 'Amount'],
      filters: [
        { field: 'Amount', operator: 'greaterThan', value: '100' },
        { field: 'IsWon', operator: 'equals', value: 'true' },
        { field: 'CloseDate', operator: 'lessThan', value: '2026-01-31' },
        { field: 'Name', operator: 'in', value: ['A', 'B'] },
      ],
      order_by: { field: 'Amount', direction: 'desc' }, limit: 5,
    }).soql).toBe(
      "SELECT Name, Amount FROM Opportunity WHERE Amount > 100 AND IsWon = true AND CloseDate < 2026-01-31 AND Name IN ('A', 'B') ORDER BY Amount DESC LIMIT 5",
    );
  });
  it('rejects fields outside the allowlist, in select, filters and order_by', () => {
    expect(code(() => build({ fields: ['Id'] }))).toBe('INVALID_TOOL_INPUT');
    expect(code(() => build({ filters: [{ field: 'Id', operator: 'equals', value: 'x' }] }))).toBe('INVALID_TOOL_INPUT');
    expect(code(() => build({ order_by: { field: 'Name; DROP', direction: 'asc' } }))).toBe('INVALID_TOOL_INPUT');
  });
  it('rejects an invalid object name, unreadable filter field, bad operator and bad values', () => {
    expect(code(() => build({ object: 'Opportunity WHERE 1=1' }))).toBe('INVALID_TOOL_INPUT');
    expect(code(() => build({ filters: [{ field: 'Secret__c', operator: 'equals', value: 'x' }] }))).toBe('INVALID_TOOL_INPUT');
    expect(code(() => build({ filters: [{ field: 'Name', operator: 'like' as never, value: 'x' }] }))).toBe('INVALID_TOOL_INPUT');
    expect(code(() => build({ filters: [{ field: 'Amount', operator: 'equals', value: '1 OR 1=1' }] }))).toBe('INVALID_TOOL_INPUT');
    expect(code(() => build({ filters: [{ field: 'CloseDate', operator: 'equals', value: 'yesterday' }] }))).toBe('INVALID_TOOL_INPUT');
    expect(code(() => build({ filters: [{ field: 'Amount', operator: 'contains', value: '1' }] }))).toBe('INVALID_TOOL_INPUT');
    expect(code(() => build({ filters: [{ field: 'Name', operator: 'in', value: Array(21).fill('a') }] }))).toBe('INVALID_TOOL_INPUT');
    expect(code(() => build({ filters: [{ field: 'Name', operator: 'equals', value: ['a'] }] }))).toBe('INVALID_TOOL_INPUT');
  });
  it('escapes quotes and backslashes', () => {
    expect(build({ filters: [{ field: 'Name', operator: 'equals', value: "O'Brien" }] }).soql).toContain("Name = 'O\\'Brien'");
    expect(build({ filters: [{ field: 'Name', operator: 'equals', value: "a\\' OR Name != '" }] }).soql)
      .toContain("Name = 'a\\\\\\' OR Name != \\''");
  });
  it('contains escapes LIKE wildcards', () => {
    expect(build({ filters: [{ field: 'Name', operator: 'contains', value: '50%_x' }] }).soql).toContain("Name LIKE '%50\\%\\_x%'");
  });
  it('clamps the limit to 25 and defaults to 10', () => {
    expect(build({ limit: 1000 }).soql).toMatch(/LIMIT 25$/);
    expect(build({}).soql).toMatch(/LIMIT 10$/);
  });
  it('drops unreadable fields and lists them; NO_ACCESS when none remain', () => {
    const r = build({ fields: ['Name', 'Secret__c'] });
    expect(r.soql).toBe('SELECT Name FROM Opportunity LIMIT 10');
    expect(r.dropped).toEqual(['Secret__c']);
    expect(code(() => build({ fields: ['Secret__c'] }))).toBe('NO_ACCESS');
  });
});

describe('buildSoql extras', () => {
  it('datetime: date-only becomes midnight Z; full ISO kept', () => {
    const t = { ...types, CreatedDate: 'datetime' };
    const a = { fields: [...allowed.fields, 'CreatedDate'] };
    const r = new Set([...readable, 'CreatedDate']);
    const q = (value: string) => buildSoql({ object: 'Opportunity', fields: ['Name'], filters: [{ field: 'CreatedDate', operator: 'greaterThan', value }] }, a, r, t).soql;
    expect(q('2026-01-01')).toContain('CreatedDate > 2026-01-01T00:00:00Z');
    expect(q('2026-01-01T10:00:00+07:00')).toContain('CreatedDate > 2026-01-01T10:00:00+07:00');
    expect(code(() => q('soon'))).toBe('INVALID_TOOL_INPUT');
  });
  it('numeric in, quote in in-values, backslash in contains', () => {
    expect(build({ filters: [{ field: 'Amount', operator: 'in', value: ['1', '2.5'] }] }).soql).toContain('Amount IN (1, 2.5)');
    expect(code(() => build({ filters: [{ field: 'Amount', operator: 'in', value: ['1', '2) OR (1=1'] }] }))).toBe('INVALID_TOOL_INPUT');
    expect(build({ filters: [{ field: 'Name', operator: 'in', value: ["O'B"] }] }).soql).toContain("Name IN ('O\\'B')");
    expect(build({ filters: [{ field: 'Name', operator: 'contains', value: 'a\\b' }] }).soql).toContain("LIKE '%a\\\\b%'");
  });
  it('rejects non-filterable filter and non-sortable order_by when caps are given', () => {
    const caps = { filterable: new Set(['Name']), sortable: new Set(['Name']) };
    const b = (i: object) => () => buildSoql({ object: 'Opportunity', fields: ['Name'], ...i } as never, allowed, readable, types, caps);
    expect(code(b({ filters: [{ field: 'Amount', operator: 'equals', value: '1' }] }))).toBe('INVALID_TOOL_INPUT');
    expect(code(b({ order_by: { field: 'Amount', direction: 'asc' } }))).toBe('INVALID_TOOL_INPUT');
    expect(code(b({ order_by: { field: 'Name', direction: 'asc' } }))).toBe('none');
  });
});

const describeBody = {
  label: 'Opportunity', queryable: true,
  fields: [{ name: 'Name', label: 'Name', type: 'string', filterable: true, sortable: true }, { name: 'Amount', label: 'Amount', type: 'currency', filterable: true, sortable: true }],
};
function fake(body: unknown = describeBody, records: unknown[] = []) {
  vi.mocked(runSf).mockImplementation(async (_c, _x, args) =>
    args[0] === 'data' ? { records, totalSize: records.length } : body);
}
beforeEach(() => {
  vi.resetAllMocks(); clearRecordCache();
  vi.mocked(readCatalog).mockResolvedValue({
    version: 1, reports: {}, skills: {}, records: { objects: { Opportunity: { fields: ['Name', 'Amount', 'Secret__c'] } } },
  });
});

describe('lookupRecords', () => {
  it('maps rows to columns and reports dropped fields', async () => {
    fake(describeBody, [{ attributes: {}, Name: 'Acme', Amount: 5 }, { attributes: {}, Name: 'Beta', Amount: null }]);
    const r = await lookupRecords(cfg, ctx, { object: 'Opportunity', fields: ['Name', 'Amount', 'Secret__c'] });
    expect(r).toEqual({
      object: 'Opportunity', objectLabel: 'Opportunity',
      columns: [{ field: 'Name', label: 'Name', type: 'string' }, { field: 'Amount', label: 'Amount', type: 'currency' }],
      rows: [['Acme', 5], ['Beta', null]], droppedFields: ['Secret__c'], total: 2, limit: 10,
    });
  });
  it('caches the describe per user', async () => {
    fake();
    await lookupRecords(cfg, ctx, { object: 'Opportunity', fields: ['Name'] });
    await lookupRecords(cfg, ctx, { object: 'Opportunity', fields: ['Name'] });
    expect(vi.mocked(runSf).mock.calls.filter((c) => c[2][0] === 'api')).toHaveLength(1);
  });
  it('NO_ACCESS when every field is unreadable or the object is not queryable', async () => {
    fake();
    await expect(lookupRecords(cfg, ctx, { object: 'Opportunity', fields: ['Secret__c'] })).rejects.toMatchObject({ code: 'NO_ACCESS' });
    clearRecordCache();
    fake({ ...describeBody, queryable: false });
    await expect(lookupRecords(cfg, ctx, { object: 'Opportunity', fields: ['Name'] })).rejects.toMatchObject({ code: 'NO_ACCESS' });
  });
  it('rejects an object outside the allowlist without calling Salesforce', async () => {
    fake();
    await expect(lookupRecords(cfg, ctx, { object: 'Account', fields: ['Name'] })).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(runSf).not.toHaveBeenCalled();
  });
});
