import { describe, expect, it } from 'vitest';
import type { Config } from '@/server/config';
import type { UserCtx } from '@/server/types';
import { AppError } from '@/server/types';
import { createSfTools } from './sfTools';

const cfg = { sfApiVersion: 'v62.0' } as Config;
const ctx = { userId: 'u1' } as UserCtx;

const f = (name: string, extra: Record<string, unknown> = {}) => ({
  name, label: name, type: 'string', referenceTo: [], relationshipName: null, filterable: true, sortable: true, ...extra,
});
const DESCRIBES: Record<string, unknown> = {
  Order: {
    name: 'Order', label: 'Order', queryable: true,
    fields: [
      f('Id', { type: 'id' }), f('OrderNumber', { nameField: true }), f('CPQ_Mother_Maiden_Name__c'), f('Status'),
      f('AccountId', { type: 'reference', referenceTo: ['Account'], relationshipName: 'Account' }),
    ],
  },
  Account: {
    name: 'Account', label: 'Account', queryable: true,
    fields: [
      f('Id', { type: 'id' }), f('Name', { nameField: true }),
      f('OwnerId', { type: 'reference', referenceTo: ['User'], relationshipName: 'Owner' }),
    ],
  },
  User: { name: 'User', label: 'User', queryable: true, fields: [f('Id', { type: 'id' }), f('Name', { nameField: true }), f('Email', { type: 'email' })] },
  Quote: { name: 'Quote', label: 'Quote', queryable: true, fields: [f('Id', { type: 'id' }), f('Name', { nameField: true })] },
  Opportunity: { name: 'Opportunity', label: 'Opportunity', queryable: true, fields: [f('Id', { type: 'id' }), f('Name', { nameField: true })] },
  OrderHistory: {
    name: 'OrderHistory', label: 'Order History', queryable: true,
    fields: [f('OrderId', { type: 'reference', referenceTo: ['Order'] }), f('Field'), f('OldValue'), f('NewValue'), f('CreatedDate')],
  },
};

function fake(o: { missing?: string[]; sobjects?: string[]; histRecords?: Record<string, unknown>[]; describes?: Record<string, unknown> } = {}) {
  const log: string[][] = [];
  const run = (async (_c: unknown, _x: unknown, args: string[]) => {
    log.push(args);
    if (args[0] === 'data') {
      const q = args[3];
      if (o.histRecords) return { records: o.histRecords };
      if (q.includes('FROM OrderHistory')) {
        return { records: [
          { Field: 'Status', OldValue: 'Draft', NewValue: 'Activated', CreatedDate: '2026-01-02T00:00:00Z', CreatedBy: { Name: 'Sales A' } },
          { Field: 'CPQ_Mother_Maiden_Name__c', OldValue: 'x', NewValue: 'y', CreatedDate: '2026-01-01T00:00:00Z', CreatedBy: { Name: 'Sales A' } },
        ] };
      }
      return { records: [{ Id: '801', Account: { Owner: { Name: 'Rina' } }, Status: 'Draft' }], totalSize: 1 };
    }
    const path = args[3];
    if (path.endsWith('/sobjects')) {
      if (o.sobjects) return { sobjects: o.sobjects.map((name) => ({ name, label: name, queryable: true })) };
      return { sobjects: [
        { name: 'Order', label: 'Order', queryable: true }, { name: 'Contact', label: 'Contact', queryable: true },
        { name: 'OrderHistory', label: 'Order History', queryable: true }, { name: 'Hidden__c', label: 'Hidden', queryable: false },
      ] };
    }
    if (path.includes('/search?q=')) {
      return { searchRecords: [{ attributes: { type: 'Order' }, Id: '801', OrderNumber: '0001' }] };
    }
    const m = /sobjects\/(\w+)\/describe/.exec(path);
    if (m && o.missing?.includes(m[1])) throw new AppError('NO_ACCESS', 'No access');
    const D = { ...DESCRIBES, ...o.describes };
    return m && D[m[1]] ? D[m[1]] : { name: m?.[1], label: m?.[1], queryable: false, fields: [] };
  }) as never;
  return { run, log };
}
let n = 0;
const make = (key = `k${n++}`, o: Parameters<typeof fake>[0] = {}, extra = new Set<string>()) => {
  const t = fake(o);
  return { ...t, tools: createSfTools(cfg, ctx, { cacheKey: key, extra, run: t.run }) };
};

describe('sfTools', () => {
  it('findObjects hides blocked and non-queryable objects', async () => {
    const { tools } = make();
    const r = await tools.findObjects('o');
    expect(r.map((x) => x.name)).toEqual(['Order', 'OrderHistory']);
  });

  it('describe removes blocked fields', async () => {
    const { tools } = make();
    const d = await tools.describe('Order');
    const names = d.fields.map((x) => x.name);
    expect(names).toContain('Status');
    expect(names).not.toContain('CPQ_Mother_Maiden_Name__c');
  });

  it('query reads relationship paths into rows', async () => {
    const { tools } = make();
    const t = await tools.query({ object: 'Order', fields: ['Status', 'Account.Owner.Name'] });
    expect(t.columns.map((c) => c.field)).toEqual(['Status', 'Account.Owner.Name']);
    expect(t.rows).toEqual([['Draft', 'Rina']]);
    expect(t.truncated).toBe(false);
  });

  it('search never includes Contact and returns only Id and name field', async () => {
    const { tools, log } = make();
    const tables = await tools.search('PT Maju (Jaya)', ['Order', 'Contact']);
    const q = decodeURIComponent(log.find((a) => a[3].includes('/search?q='))![3].split('q=')[1]);
    expect(q).not.toContain('Contact');
    expect(q).toContain('RETURNING Order(Id, OrderNumber LIMIT 10)');
    expect(q).toContain('PT Maju \\(Jaya\\)');
    expect(tables[0].rows).toEqual([['801', '0001']]);
  });

  it('search rejects short and long text', async () => {
    const { tools } = make();
    await expect(tools.search('a')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    await expect(tools.search('a'.repeat(101))).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
  });

  it('history drops rows for blocked fields', async () => {
    const { tools } = make();
    const t = await tools.history('Order', '801000000000001AAA');
    expect(t.rows.map((r) => r[0])).toEqual(['Status']);
  });

  it('history refuses an invalid recordId before any call', async () => {
    const { tools } = make();
    await expect(tools.history('Order', "x' OR '1'='1")).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(tools.calls()).toBe(0);
  });

  it('history refuses a blocked object', async () => {
    const { tools } = make();
    await expect(tools.history('Contact', '003000000000001AAA')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(tools.calls()).toBe(0);
  });

  it('calls() counts every run and the cache is keyed by cacheKey', async () => {
    const a = make('same');
    await a.tools.describe('Order');
    await a.tools.describe('Order');
    expect(a.tools.calls()).toBe(1);
    const b = make('same');
    await b.tools.describe('Order');
    expect(b.tools.calls()).toBe(0);
    const c = make('other');
    await c.tools.describe('Order');
    expect(c.tools.calls()).toBe(1);
  });

  it('describe hides an extra-blocked field', async () => {
    const { tools } = make(undefined, {}, new Set(['Order.Status']));
    expect((await tools.describe('Order')).fields.map((x) => x.name)).not.toContain('Status');
  });

  it('search escapes } and uses a per-object LIMIT', async () => {
    const { tools, log } = make();
    await tools.search('ab}c', ['Order', 'Account']);
    const q = decodeURIComponent(log.find((a) => a[3].includes('/search?q='))![3].split('q=')[1]);
    expect(q).toContain('ab\\}c');
    expect(q).toContain('Order(Id, OrderNumber LIMIT 10)');
    expect(q).toContain('Account(Id, Name LIMIT 10)');
    expect(q).not.toMatch(/\) LIMIT 10$/);
  });

  it('search marks truncated per object at 10 rows', async () => {
    const t = fake();
    const run = (async (c: unknown, x: unknown, args: string[]) => {
      if (args[3]?.includes('/search?q=')) {
        return { searchRecords: Array.from({ length: 10 }, (_, i) => ({ attributes: { type: 'Order' }, Id: `i${i}`, OrderNumber: `${i}` })) };
      }
      return (t.run as never as (...a: unknown[]) => unknown)(c, x, args);
    }) as never;
    const tools = createSfTools(cfg, ctx, { cacheKey: `k${n++}`, extra: new Set(), run });
    expect((await tools.search('abc', ['Order']))[0].truncated).toBe(true);
  });

  it('search skips a missing default object', async () => {
    const { tools } = make(undefined, { missing: ['Quote'] });
    const r = await tools.search('abc');
    expect(r.map((x) => x.object)).toEqual(['Order']);
  });

  it('search fails when every object is skipped', async () => {
    const { tools } = make(undefined, { missing: ['Order'] });
    await expect(tools.search('abc', ['Order'])).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
  });

  it('search skips a non-searchable object', async () => {
    const { tools } = make(undefined, { describes: { Quote: { ...(DESCRIBES.Quote as object), searchable: false } } });
    expect((await tools.search('abc')).map((x) => x.object)).toEqual(['Order']);
  });

  it('search refuses email or phone text', async () => {
    const { tools } = make();
    await expect(tools.search('bob@example.com')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    await expect(tools.search('+62 812 3456 7890')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(tools.calls()).toBe(0);
  });

  it('query sets truncated when rows equal the limit', async () => {
    const { tools } = make();
    const t = await tools.query({ object: 'Order', fields: ['Status'], limit: 1 });
    expect(t.truncated).toBe(true);
  });

  it('findObjects matches on name', async () => {
    const { tools } = make();
    expect((await tools.findObjects('hidden')).length).toBe(0);
    expect((await tools.findObjects('ORDERH')).map((x) => x.name)).toEqual(['OrderHistory']);
  });

  it('history uses FieldHistory for standard objects', async () => {
    const { tools, log } = make(undefined, {
      sobjects: ['Opportunity', 'OpportunityFieldHistory'],
      describes: { OpportunityFieldHistory: { name: 'OpportunityFieldHistory', label: 'H', queryable: true, fields: [f('OpportunityId', { type: 'reference', referenceTo: ['Opportunity'] }), f('Field')] } },
      histRecords: [],
    });
    await tools.history('Opportunity', '006000000000001AAA');
    expect(log.some((a) => a[3]?.includes('FROM OpportunityFieldHistory'))).toBe(true);
  });

  it('history uses __History for custom objects', async () => {
    const { tools, log } = make(undefined, {
      sobjects: ['Foo__c', 'Foo__History'],
      describes: {
        Foo__c: { name: 'Foo__c', label: 'Foo', queryable: true, fields: [f('Id', { type: 'id' })] },
        Foo__History: { name: 'Foo__History', label: 'H', queryable: true, fields: [f('ParentId', { type: 'reference', referenceTo: ['Foo__c'] }), f('Field')] },
      },
      histRecords: [],
    });
    await tools.history('Foo__c', 'a00000000000001AAA');
    expect(log.some((a) => a[3]?.includes('FROM Foo__History WHERE ParentId'))).toBe(true);
  });

  it('history fails clearly when no history object exists', async () => {
    const { tools } = make(undefined, { sobjects: ['Order'] });
    await expect(tools.history('Order', '801000000000001AAA')).rejects.toBeInstanceOf(AppError);
  });

  it('history keeps a lookup row reported as Owner', async () => {
    const { tools } = make(undefined, {
      describes: { Order: { ...(DESCRIBES.Order as { fields: unknown[] }), fields: [...(DESCRIBES.Order as { fields: unknown[] }).fields, f('OwnerId', { type: 'reference', referenceTo: ['User'], relationshipName: 'Owner' })] } },
      histRecords: [{ Field: 'Owner', OldValue: 'A', NewValue: 'B', CreatedDate: '2026-01-01T00:00:00Z', CreatedBy: { Name: 'X' } }, { Field: 'Mystery', OldValue: 'a', NewValue: 'b', CreatedDate: '2026-01-01T00:00:00Z', CreatedBy: { Name: 'X' } }],
    });
    const t = await tools.history('Order', '801000000000001AAA');
    expect(t.rows.map((r) => r[0])).toEqual(['Owner']);
  });

  it('history caches the global sobject list', async () => {
    const { tools, log } = make();
    await tools.history('Order', '801000000000001AAA');
    await tools.history('Order', '801000000000001AAA');
    expect(log.filter((a) => a[3]?.endsWith('/sobjects')).length).toBe(1);
  });
});
