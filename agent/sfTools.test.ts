import { describe, expect, it } from 'vitest';
import type { Config } from '@/server/config';
import type { UserCtx } from '@/server/types';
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

function fake() {
  const log: string[][] = [];
  const run = (async (_c: unknown, _x: unknown, args: string[]) => {
    log.push(args);
    if (args[0] === 'data') {
      const q = args[3];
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
      return { sobjects: [
        { name: 'Order', label: 'Order', queryable: true }, { name: 'Contact', label: 'Contact', queryable: true },
        { name: 'OrderHistory', label: 'Order History', queryable: true }, { name: 'Hidden__c', label: 'Hidden', queryable: false },
      ] };
    }
    if (path.includes('/search?q=')) {
      return { searchRecords: [{ attributes: { type: 'Order' }, Id: '801', OrderNumber: '0001' }] };
    }
    const m = /sobjects\/(\w+)\/describe/.exec(path);
    return m && DESCRIBES[m[1]] ? DESCRIBES[m[1]] : { name: m?.[1], label: m?.[1], queryable: false, fields: [] };
  }) as never;
  return { run, log };
}
let n = 0;
const make = (key = `k${n++}`) => {
  const t = fake();
  return { ...t, tools: createSfTools(cfg, ctx, { cacheKey: key, extra: new Set(), run: t.run }) };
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
    expect(q).toContain('RETURNING Order(Id, OrderNumber)');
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
});
