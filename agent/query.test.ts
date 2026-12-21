import { describe, expect, it } from 'vitest';
import { buildAgentQuery, type Describe } from './query';
import type { FieldMeta } from './policy';

const f = (name: string, o: Partial<FieldMeta> = {}): FieldMeta => ({
  name, label: name, type: 'string', referenceTo: [], relationshipName: null,
  filterable: true, sortable: true, polymorphic: false, nameField: false, ...o,
});
const ref = (name: string, rel: string, to: string[], o: Partial<FieldMeta> = {}) =>
  f(name, { type: 'reference', referenceTo: to, relationshipName: rel, ...o });
const mk = (name: string, fields: FieldMeta[]): Describe => ({
  name, label: name, queryable: true, fields: new Map(fields.map((x) => [x.name, x])),
});

const DESC: Record<string, Describe> = {
  Order: mk('Order', [
    f('Id', { type: 'id' }), f('OrderNumber'), f('Notes', { filterable: false }),
    f('TotalAmount', { type: 'currency' }),
    ref('AccountId', 'Account', ['Account']),
    ref('BillToContactId', 'BillToContact', ['Contact']),
    ref('OwnerId', 'Owner', ['User']),
    ref('WhatId', 'What', ['Account', 'Order'], { polymorphic: true }),
  ]),
  Account: mk('Account', [
    f('Name'), f('PersonEmail', { type: 'email' }), ref('OwnerId', 'Owner', ['User']),
  ]),
  User: mk('User', [ref('ManagerId', 'Manager', ['User']), ref('AccountId', 'Account', ['Account']), f('Name'), f('Email', { type: 'email' }), f('Title')]),
  Contact: mk('Contact', [f('Name')]),
};
const describeFn = async (o: string) => {
  if (!DESC[o]) throw new Error(`no describe ${o}`);
  return DESC[o];
};
const run = (input: Parameters<typeof buildAgentQuery>[0]) => buildAgentQuery(input, describeFn, new Set());

import { AppError } from '../src/server/types';

describe('buildAgentQuery', () => {
  it('builds a 2-hop path', async () => {
    const r = await run({ object: 'Order', fields: ['OrderNumber', 'Account.Owner.Name'] });
    expect(r.soql).toBe('SELECT OrderNumber, Account.Owner.Name FROM Order LIMIT 10');
    expect(r.columns[1]).toEqual({ field: 'Account.Owner.Name', label: 'Name', type: 'string' });
    expect(r.limit).toBe(10);
  });
  it.each([
    ['Account.PersonEmail', /not available/],
    ['BillToContact.Name', /not available/],
    ['Owner.Email', /not available/],
    ['What.Name', /not available/],
    ['A.B.C.D', /too deep|not available/],
    ['Owner.Manager.Name', /not available/],
    ['Owner.Account.Name', /not available/],
    ['Account.Bogus', /Bogus/],
    ['Account;DROP', /not available/],
  ])('refuses %s', async (field, msg) => {
    await expect(run({ object: 'Order', fields: [field] })).rejects.toThrow(msg);
  });
  it('refuses blocked or non-queryable root', async () => {
    await expect(run({ object: 'Contact', fields: ['Name'] })).rejects.toThrow();
    DESC.Hidden = { ...mk('Hidden', [f('Name')]), queryable: false };
    await expect(run({ object: 'Hidden', fields: ['Name'] })).rejects.toThrow();
  });
  it('throws AppError', async () => {
    await expect(run({ object: 'Order', fields: ['Nope'] })).rejects.toBeInstanceOf(AppError);
  });
  it('caps limit at 50', async () => {
    expect((await run({ object: 'Order', fields: ['Id'], limit: 500 })).soql).toMatch(/LIMIT 50$/);
  });
  it('escapes % in contains', async () => {
    const r = await run({ object: 'Order', fields: ['Id'], filters: [{ field: 'Account.Name', operator: 'contains', value: '50%' }] });
    expect(r.soql).toContain("WHERE Account.Name LIKE '%50\\%%'");
  });
  it('refuses filter on non-filterable and sort on blocked', async () => {
    await expect(run({ object: 'Order', fields: ['Id'], filters: [{ field: 'Notes', operator: 'equals', value: 'x' }] })).rejects.toThrow(/filter/);
    await expect(run({ object: 'Order', fields: ['Id'], order_by: { field: 'Account.PersonEmail', direction: 'asc' } })).rejects.toThrow();
  });
  it('orders by a path', async () => {
    const r = await run({ object: 'Order', fields: ['Id'], order_by: { field: 'Account.Name', direction: 'desc' } });
    expect(r.soql).toContain('ORDER BY Account.Name DESC');
  });
  it('rejects unknown root field with its name', async () => {
    await expect(run({ object: 'Order', fields: ['Nope'] })).rejects.toThrow(/Nope/);
  });
});
