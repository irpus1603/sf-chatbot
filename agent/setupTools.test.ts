import { describe, expect, it } from 'vitest';
import type { Config } from '@/server/config';
import type { UserCtx } from '@/server/types';
import { AppError } from '@/server/types';
import { leaksNumbers } from '@/server/answer/numberLeak';
import { createSfTools } from './sfTools';

const cfg = { sfApiVersion: 'v62.0' } as Config;
const ctx = { userId: 'u1' } as UserCtx;
const HIDDEN = 'hidden: uses a personal-data field';

const f = (name: string, extra: Record<string, unknown> = {}) => ({
  name, label: name, type: 'string', referenceTo: [], relationshipName: null, filterable: true, sortable: true, ...extra,
});
const ref = (name: string, to: string[], rel: string, extra: Record<string, unknown> = {}) =>
  f(name, { type: 'reference', referenceTo: to, relationshipName: rel, ...extra });

const DESCRIBES: Record<string, unknown> = {
  Quote: {
    name: 'Quote', label: 'Quote', queryable: true,
    fields: [
      f('Id', { type: 'id' }), f('Name', { nameField: true }), f('Discount__c', { type: 'percent' }),
      ref('OpportunityId', ['Opportunity'], 'Opportunity', { relationshipOrder: 1, cascadeDelete: true }),
      ref('AccountId', ['Account'], 'Account'),
      ref('ContactId', ['Contact'], 'Contact'),
      ref('OwnerId', ['Group', 'User'], 'Owner'),
    ],
    childRelationships: [
      { childSObject: 'QuoteLineItem', field: 'QuoteId', relationshipName: 'QuoteLineItems', cascadeDelete: true },
      { childSObject: 'Order', field: 'QuoteId', relationshipName: 'Orders', cascadeDelete: false },
      { childSObject: 'QuoteHistory', field: 'QuoteId', relationshipName: 'Histories', cascadeDelete: true },
      { childSObject: 'ContactFoo', field: 'QuoteId', relationshipName: null, cascadeDelete: false },
      { childSObject: 'OldThing', field: 'QuoteId', relationshipName: 'OldThings', deprecatedAndHidden: true },
    ],
  },
  Order: {
    name: 'Order', label: 'Order', queryable: true,
    fields: [
      f('Id', { type: 'id', nillable: false, createable: false, unique: false }),
      f('Status', { nillable: false, createable: true, defaultValue: 'Draft' }),
      f('Total__c', { type: 'currency', calculated: true, calculatedFormula: 'Amount__c * 2', nillable: true, createable: false }),
      f('Ext_Ref__c', { unique: true, externalId: true, nillable: true, createable: true }),
      f('IsFlag__c', { type: 'boolean', nillable: false, createable: true, defaultValueFormula: 'false' }),
      f('Leak__c', { calculated: true, calculatedFormula: 'Contact__r.Email & " " & $User.Email' }),
    ],
  },
  Foo__c: { name: 'Foo__c', label: 'Foo', queryable: true, fields: [f('Id', { type: 'id' })] },
};

type Handler = (args: string[]) => unknown;
function make(handler: Handler = () => ({ records: [] }), extra = new Set<string>()) {
  const log: string[][] = [];
  const run = (async (_c: unknown, _x: unknown, args: string[]) => {
    log.push(args);
    const m = args[0] === 'api' ? /sobjects\/(\w+)\/describe/.exec(args[3]) : null;
    if (m && DESCRIBES[m[1]]) return DESCRIBES[m[1]];
    return handler(args);
  }) as never;
  const tools = createSfTools(cfg, ctx, { cacheKey: `st${Math.random()}`, extra, run });
  return { tools, log };
}
// The SOQL of a request: tooling path decoded, or the data query text.
const soqlOf = (a: string[]) => (a[0] === 'data' ? a[3] : decodeURIComponent(a[3].split('q=')[1] ?? ''));
const isTooling = (a: string[]) => a[0] === 'api' && a[3].startsWith('/services/data/v62.0/tooling/query?q=');
const recs = (n: number, mk: (i: number) => Record<string, unknown>) => ({ records: Array.from({ length: n }, (_, i) => mk(i)) });

describe('objectMap', () => {
  it('lists outgoing and incoming links without blocked objects, counted once', async () => {
    const { tools, log } = make();
    const t = await tools.objectMap('Quote');
    expect(t.kind).toBe('object_map');
    expect(t.title).toBe('Quote relationships');
    expect(t.object).toBe('Quote');
    expect(t.columns.map((c) => c.label)).toEqual(['Direction', 'Field', 'Related object', 'Relationship', 'Relationship name']);
    expect(t.rows).toEqual([
      ['outgoing', 'OpportunityId', 'Opportunity', 'master-detail', 'Opportunity'],
      ['outgoing', 'AccountId', 'Account', 'lookup', 'Account'],
      ['outgoing', 'OwnerId', 'Group', 'lookup', 'Owner'],
      ['outgoing', 'OwnerId', 'User', 'lookup', 'Owner'],
      ['incoming', 'QuoteId', 'Order', 'lookup', 'Orders'],
      ['incoming', 'QuoteId', 'QuoteLineItem', 'master-detail', 'QuoteLineItems'],
    ]);
    expect(JSON.stringify(t)).not.toContain('Contact');
    expect(t.truncated).toBe(false);
    expect(tools.calls()).toBe(1);
    expect(tools.sfMs()).toHaveLength(log.length);
  });

  it('keeps 25 incoming links and marks truncated', async () => {
    const q = DESCRIBES.Quote as { childRelationships: unknown[] };
    const saved = q.childRelationships;
    q.childRelationships = Array.from({ length: 26 }, (_, i) => ({ childSObject: `Child${i}__c`, field: 'Quote__c', relationshipName: `Kids${i}__r` }));
    try {
      const { tools } = make();
      const t = await tools.objectMap('Quote');
      expect(t.rows.filter((r) => r[0] === 'incoming')).toHaveLength(25);
      expect(t.truncated).toBe(true);
    } finally {
      q.childRelationships = saved;
    }
  });

  const withQuote = async (over: Record<string, unknown>, fn: () => Promise<void>) => {
    const q = DESCRIBES.Quote as Record<string, unknown>;
    const saved = { ...q };
    Object.assign(q, over);
    try { await fn(); } finally { for (const k of Object.keys(q)) delete q[k]; Object.assign(q, saved); }
  };
  const SYSTEM_CHILDREN = [
    'QuoteShare', 'QuoteFeed', 'QuoteChangeEvent', 'Foo__Share', 'ContentDocumentLink', 'AttachedContentDocument', 'CombinedAttachment',
    'Note', 'NoteAndAttachment', 'Task', 'Event', 'OpenActivity', 'ActivityHistory', 'ProcessInstance', 'ProcessInstanceHistory',
    'TopicAssignment', 'EntitySubscription', 'FeedItem', 'RecordAction', 'DuplicateRecordItem',
  ];

  it('drops system children before the cap so Order, Opportunity and Quote survive 30 system children', async () => {
    const system = Array.from({ length: 30 }, (_, i) => ({ childSObject: SYSTEM_CHILDREN[i % SYSTEM_CHILDREN.length], field: 'ParentId', relationshipName: `Sys${i}` }));
    const business = ['Order', 'Opportunity', 'Quote'].map((o) => ({ childSObject: o, field: 'Quote__c', relationshipName: `${o}s__r` }));
    await withQuote({ childRelationships: [...system, ...business] }, async () => {
      const t = await make().tools.objectMap('Quote');
      const inc = t.rows.filter((r) => r[0] === 'incoming').map((r) => r[2]);
      expect(inc).toEqual(['Opportunity', 'Quote', 'Order']);
      expect(t.truncated).toBe(false);
    });
  });

  it('drops CreatedById and LastModifiedById, keeps OwnerId, and puts custom objects first in a stable order', async () => {
    await withQuote({
      fields: [
        f('Id', { type: 'id' }),
        ref('CreatedById', ['User'], 'CreatedBy'), ref('LastModifiedById', ['User'], 'LastModifiedBy'),
        ref('AccountId', ['Account'], 'Account'), ref('Plan__c', ['Plan__c'], 'Plan__r'),
        ref('OwnerId', ['Group', 'User'], 'Owner'), ref('Site__c', ['Site__c'], 'Site__r'),
      ],
      childRelationships: [
        { childSObject: 'Order', field: 'QuoteId', relationshipName: 'Orders' },
        { childSObject: 'Line__c', field: 'Quote__c', relationshipName: 'Lines__r' },
        { childSObject: 'Task', field: 'WhatId', relationshipName: 'Tasks' },
        { childSObject: 'Opportunity', field: 'SyncedQuoteId', relationshipName: 'Opps' },
        { childSObject: 'Step__c', field: 'Quote__c', relationshipName: 'Steps__r' },
        { childSObject: 'Timeshare', field: 'QuoteId', relationshipName: 'Timeshares' },
      ],
    }, async () => {
      const t = await make().tools.objectMap('Quote');
      expect(t.rows.map((r) => [r[0], r[1], r[2]])).toEqual([
        ['outgoing', 'AccountId', 'Account'], ['outgoing', 'Plan__c', 'Plan__c'], ['outgoing', 'Site__c', 'Site__c'],
        ['outgoing', 'OwnerId', 'Group'], ['outgoing', 'OwnerId', 'User'],
        ['incoming', 'SyncedQuoteId', 'Opportunity'], ['incoming', 'QuoteId', 'Order'],
        ['incoming', 'Quote__c', 'Line__c'], ['incoming', 'Quote__c', 'Step__c'], ['incoming', 'QuoteId', 'Timeshare'],
      ]);
    });
  });

  it('keeps core sales objects first in the documented order when 30 custom children crowd the cap', async () => {
    const custom = Array.from({ length: 30 }, (_, i) => ({ childSObject: `Thing${i}__c`, field: 'Quote__c', relationshipName: `T${i}__r` }));
    const core = ['Case', 'Quote', 'Order', 'Opportunity', 'Asset'].map((o) => ({ childSObject: o, field: 'QuoteId', relationshipName: `${o}s` }));
    await withQuote({ childRelationships: [...custom, ...core] }, async () => {
      const t = await make().tools.objectMap('Quote');
      const inc = t.rows.filter((r) => r[0] === 'incoming').map((r) => r[2]);
      expect(inc).toHaveLength(25);
      expect(inc.slice(0, 5)).toEqual(['Opportunity', 'Quote', 'Order', 'Case', 'Asset']);
      expect(inc[5]).toBe('Thing0__c');
      expect(t.truncated).toBe(true);
    });
  });

  it('orders outgoing links by the same rule, core objects first', async () => {
    const customRefs = Array.from({ length: 30 }, (_, i) => ref(`C${i}__c`, [`Thing${i}__c`], `C${i}__r`));
    await withQuote({
      fields: [f('Id', { type: 'id' }), ...customRefs, ref('AccountId', ['Account'], 'Account'), ref('OpportunityId', ['Opportunity'], 'Opportunity'), ref('ContractId', ['Contract'], 'Contract')],
      childRelationships: [],
    }, async () => {
      const t = await make().tools.objectMap('Quote');
      const out = t.rows.map((r) => r[2]);
      expect(out.slice(0, 4)).toEqual(['Opportunity', 'Contract', 'Account', 'Thing0__c']);
      expect(out).toHaveLength(25);
    });
  });

  it('scrubs the label in the title (M6)', async () => {
    await withQuote({ label: 'Quote a.b@example.com' }, async () => {
      expect((await make().tools.objectMap('Quote')).title).toBe('Quote [hidden] relationships');
    });
  });

  it('refuses a blocked object before any call', async () => {
    const { tools } = make();
    await expect(tools.objectMap('Contact')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(tools.calls()).toBe(0);
  });
});

const ORDER_QUERIES = [
  "SELECT Id, ValidationName, Active, ErrorDisplayField, Description FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = 'Order' ORDER BY ValidationName LIMIT 31",
  "SELECT ApiName, Label, IsActive, TriggerType, RecordTriggerType, ProcessType, ActiveVersionId, LatestVersionId FROM FlowDefinitionView WHERE TriggerObjectOrEvent.QualifiedApiName = 'Order' ORDER BY Label LIMIT 31",
  "SELECT Name, Status, UsageBeforeInsert, UsageAfterInsert, UsageBeforeUpdate, UsageAfterUpdate, UsageBeforeDelete, UsageAfterDelete, UsageAfterUndelete FROM ApexTrigger WHERE TableEnumOrId = 'Order' ORDER BY Name LIMIT 31",
  "SELECT Id, Name FROM WorkflowRule WHERE TableEnumOrId = 'Order' ORDER BY Name LIMIT 31",
  "SELECT Name, DeveloperName, State, Type FROM ProcessDefinition WHERE TableEnumOrId = 'Order' ORDER BY Name LIMIT 31",
];
const orderData: Handler = (a) => {
  const q = soqlOf(a);
  if (q.includes('FROM ValidationRule')) return { records: [{ Id: '03d1', ValidationName: 'Need_Status', Active: true, ErrorDisplayField: 'Status', Description: 'ask a.b@example.com' }] };
  if (q.includes('FROM FlowDefinitionView')) return { records: [{ ApiName: 'Order_After_Save', Label: 'Order After Save', IsActive: true, TriggerType: 'RecordAfterSave', RecordTriggerType: 'CreateAndUpdate', ProcessType: 'AutoLaunchedFlow' }] };
  if (q.includes('FROM ApexTrigger')) return { records: [{ Name: 'OrderTrigger', Status: 'Active', UsageBeforeInsert: true, UsageAfterUpdate: true }] };
  if (q.includes('FROM WorkflowRule')) return { records: [{ Id: '01Q1', Name: 'Notify' }] };
  if (q.includes('FROM ProcessDefinition')) return { records: [{ Name: 'Big Order', DeveloperName: 'Big_Order', State: 'Active', Type: 'Approval' }] };
  return { records: [] };
};

describe('automation', () => {
  it('runs the five verified queries and builds one table per kind, counted once', async () => {
    const { tools, log } = make(orderData);
    const ts = await tools.automation('Order');
    // Besides the five queries, one describe of Order (to check the validation rule's Error field, M5).
    const isDescribe = (a: string[]) => a[0] === 'api' && a[3] === '/services/data/v62.0/sobjects/Order/describe';
    expect(log.filter(isDescribe)).toHaveLength(1);
    expect(log.filter((a) => !isDescribe(a)).map(soqlOf).sort()).toEqual([...ORDER_QUERIES].sort());
    const tooling = log.filter(isTooling).map(soqlOf);
    expect(tooling).toHaveLength(3);
    expect(log.filter((a) => a[0] === 'data').map(soqlOf)).toEqual([ORDER_QUERIES[1], ORDER_QUERIES[4]]);
    expect(ts.map((t) => t.columns.map((c) => c.label))).toEqual([
      ['Name', 'Active', 'Error field', 'Description'],
      ['Label', 'API name', 'Active', 'Trigger', 'When', 'Type'],
      ['Name', 'Active', 'Events'],
      ['Name'],
      ['Name', 'API name', 'Active'],
    ]);
    expect(ts[0].rows).toEqual([['Need_Status', true, 'Status', 'ask [hidden]']]);
    expect(ts[1].rows).toEqual([['Order After Save', 'Order_After_Save', true, 'createandupdate', 'after save', 'AutoLaunchedFlow']]);
    expect(ts[2].rows).toEqual([['OrderTrigger', true, 'before insert, after update']]);
    expect(ts[3].rows).toEqual([['Notify']]);
    expect(ts[4].rows).toEqual([['Big Order', 'Big_Order', true]]);
    expect(tools.calls()).toBe(1);
    expect(tools.sfMs()).toHaveLength(6);
  });

  it('a kind refused gives a zero-row table with a note; the others are filled', async () => {
    const { tools } = make((a) => {
      if (soqlOf(a).includes('FROM ApexTrigger')) throw new AppError('NO_ACCESS', 'x', { code: 'INSUFFICIENT_ACCESS' });
      return orderData(a);
    });
    const ts = await tools.automation('Order');
    expect(ts[2].rows).toEqual([]);
    expect(ts[2].note).toBe('not readable with your access');
    expect(ts[0].rows).toHaveLength(1);
    expect(ts[0].note).toBeUndefined();
  });

  it('all kinds refused throws NO_ACCESS (Salesforce error codes included)', async () => {
    const { tools } = make((a) => {
      if (a[0] === 'data') throw new AppError('SF_UNAVAILABLE', 'x', { code: 'INVALID_TYPE' });
      throw new AppError('NO_ACCESS', 'x', { statusCode: 403 });
    });
    await expect(tools.automation('Order')).rejects.toMatchObject({ code: 'NO_ACCESS' });
  });

  it('all kinds failing without a refusal rethrows the first error', async () => {
    const { tools } = make(() => { throw new AppError('SF_UNAVAILABLE', 'timed out'); });
    await expect(tools.automation('Order')).rejects.toMatchObject({ code: 'SF_UNAVAILABLE' });
  });

  it('a SESSION_EXPIRED anywhere is rethrown', async () => {
    const { tools } = make((a) => {
      if (soqlOf(a).includes('FROM WorkflowRule')) throw new AppError('SESSION_EXPIRED', 'x');
      return orderData(a);
    });
    await expect(tools.automation('Order')).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });

  it('keeps 30 rows of 31 and marks truncated', async () => {
    const { tools } = make((a) => (soqlOf(a).includes('FROM WorkflowRule') ? recs(31, (i) => ({ Id: `x${i}`, Name: `W${i}` })) : { records: [] }));
    const [t] = await tools.automation('Order', ['workflow_rules']);
    expect(t.rows).toHaveLength(30);
    expect(t.truncated).toBe(true);
  });

  it('a custom object uses the EntityDefinition DurableId as the table key', async () => {
    const { tools, log } = make((a) => {
      const q = soqlOf(a);
      if (q.includes('FROM EntityDefinition')) return { records: [{ DurableId: '01I5g000000ABCD' }] };
      if (q.includes('FROM ApexTrigger')) return { records: [{ Name: 'FooTrigger', Status: 'Active' }] };
      return { records: [] };
    });
    await tools.automation('Foo__c', ['triggers']);
    expect(log.map(soqlOf)).toEqual([
      "SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = 'Foo__c'",
      "SELECT Name, Status, UsageBeforeInsert, UsageAfterInsert, UsageBeforeUpdate, UsageAfterUpdate, UsageBeforeDelete, UsageAfterDelete, UsageAfterUndelete FROM ApexTrigger WHERE TableEnumOrId = '01I5g000000ABCD' ORDER BY Name LIMIT 31",
    ]);
    expect(log.every(isTooling)).toBe(true);
    expect(tools.calls()).toBe(1);
  });

  it('leaves out kinds with zero rows and no note (I2)', async () => {
    const { tools } = make((a) => (soqlOf(a).includes('FROM ApexTrigger') ? orderData(a) : { records: [] }));
    const ts = await tools.automation('Order');
    expect(ts.map((t) => t.title)).toEqual(['Apex triggers on Order']);
  });

  it('keeps an empty kind that carries a note (I2)', async () => {
    const { tools } = make((a) => {
      const q = soqlOf(a);
      if (q.includes('FROM ApexTrigger')) throw new AppError('NO_ACCESS', 'x', { code: 'INSUFFICIENT_ACCESS' });
      return q.includes('FROM WorkflowRule') ? orderData(a) : { records: [] };
    });
    const ts = await tools.automation('Order');
    expect(ts.map((t) => [t.title, t.note])).toEqual([['Apex triggers on Order', 'not readable with your access'], ['Workflow rules on Order', undefined]]);
  });

  it('when every kind is empty, returns one Kind/Count summary titled with the object label (I2)', async () => {
    const { tools } = make();
    const ts = await tools.automation('Foo__c', ['flows', 'validation_rules']);
    expect(ts).toHaveLength(1);
    expect(ts[0]).toMatchObject({ title: 'Automation on Foo', object: 'Foo__c', truncated: false, kind: 'setup' });
    expect(ts[0].columns.map((c) => c.label)).toEqual(['Kind', 'Count']);
    expect(ts[0].rows).toEqual([['Record-triggered flows', 0], ['Validation rules', 0]]);
    expect(tools.calls()).toBe(1);
  });

  it('an answer saying 0 after an all-empty automation call is not a number leak (R11)', async () => {
    const ts = await make().tools.automation('Foo__c', ['flows']);
    expect(ts[0].columns.map((c) => c.type)).toEqual(['string', 'string']);
    expect(ts[0].rows).toEqual([['Record-triggered flows', 0]]);
    expect(leaksNumbers('There are 0 record-triggered flows on Foo.', ts)).toBe(false);
  });

  it('automation tables are marked kind setup (M4)', async () => {
    const { tools } = make(orderData);
    expect((await tools.automation('Order')).every((t) => t.kind === 'setup')).toBe(true);
  });

  it('a blocked Error field in the validation rule list shows the hidden text (M5)', async () => {
    const { tools } = make((a) => (soqlOf(a).includes('FROM ValidationRule')
      ? { records: [{ ValidationName: 'A', Active: true, ErrorDisplayField: 'Customer_Email__c' }, { ValidationName: 'B', Active: true, ErrorDisplayField: 'Status' }] }
      : { records: [] }));
    const [t] = await tools.automation('Order', ['validation_rules']);
    expect(t.rows.map((r) => r[2])).toEqual([HIDDEN, 'Status']);
  });

  it('refuses unknown kinds and blocked objects before any call', async () => {
    const { tools } = make();
    await expect(tools.automation('Order', ['bodies' as never])).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    await expect(tools.automation('Lead')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(tools.calls()).toBe(0);
  });
});

describe('automationDetail', () => {
  const vr = (formula: string, msg = 'Discount too high, ask x.y@example.com') => (a: string[]) => {
    const q = soqlOf(a);
    if (q.includes('ValidationName = ')) return { records: [{ Id: '03d000000000001AAA', ValidationName: 'Check_Discount', Active: true }] };
    if (q.startsWith('SELECT Metadata FROM ValidationRule')) {
      return { records: [{ Metadata: { errorConditionFormula: formula, errorMessage: msg, errorDisplayField: 'Discount__c', active: true, description: 'Limit' } }] };
    }
    return { records: [] };
  };

  it('validation rule: id then Metadata by Id; formula and message shown scrubbed', async () => {
    const { tools, log } = make(vr('Discount__c > 0.2'));
    const t = await tools.automationDetail('validation_rule', 'Quote', 'Check_Discount');
    const q = log.filter(isTooling).map(soqlOf);
    expect(q).toEqual([
      "SELECT Id, ValidationName, Active FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = 'Quote' AND ValidationName = 'Check_Discount' LIMIT 1",
      "SELECT Metadata FROM ValidationRule WHERE Id = '03d000000000001AAA'",
    ]);
    expect(t.columns.map((c) => c.label)).toEqual(['Item', 'Value']);
    expect(t.rows).toEqual([
      ['Name', 'Check_Discount'], ['Active', true], ['Error field', 'Discount__c'],
      ['Condition', 'Discount__c > 0.2'], ['Error message', 'Discount too high, ask [hidden]'], ['Description', 'Limit'],
    ]);
    expect(tools.calls()).toBe(1);
  });

  it.each([
    'ISBLANK(Contact.Email)',
    'Contact__r.Phone != null',
    "$User.Email = 'x'",
    'ContactId != null',
    'Owner.ProfileId != null',
    'ISBLANK(Account.Owner.Username)',
    "Opportunity.Owner.Alias = 'x'",
    'Account.CreatedBy.CommunityNickname != null',
    'Opportunity.LastModifiedBy.FederationIdentifier != null',
    '$Record__Prior.ContactId != null',
    '$Record__Prior.Account.Owner.Username != null',
    'Account.Parent.Name != null',
    'Unknown__r.Name != null',
  ])('validation rule formula naming a blocked field is hidden: %s', async (formula) => {
    const { tools } = make(vr(formula));
    const t = await tools.automationDetail('validation_rule', 'Quote', 'Check_Discount');
    expect(t.rows.find((r) => r[0] === 'Condition')![1]).toBe(HIDDEN);
  });

  it.each([
    'Discount__c > 0.2',
    "ISPICKVAL(Status, 'Draft')",
    "Owner.Title = 'x'",
    'Account.Name != null',
    'Account.Owner.Title != null',
    '$Record__Prior.Discount__c != Discount__c',
  ])('ordinary formula is shown: %s', async (formula) => {
    const { tools } = make(vr(formula));
    const t = await tools.automationDetail('validation_rule', 'Quote', 'Check_Discount');
    expect(t.rows.find((r) => r[0] === 'Condition')![1]).toBe(formula);
  });

  it('validation rule formula naming an admin-blocked field is hidden', async () => {
    const { tools } = make(vr('Discount__c > 0.2'), new Set(['Quote.Discount__c']));
    const t = await tools.automationDetail('validation_rule', 'Quote', 'Check_Discount');
    expect(t.rows.find((r) => r[0] === 'Condition')![1]).toBe(HIDDEN);
  });

  it('not found gives NO_DATA', async () => {
    const { tools } = make();
    await expect(tools.automationDetail('validation_rule', 'Quote', 'Nope')).rejects.toMatchObject({ code: 'NO_DATA', message: 'No validation_rule named Nope on Quote' });
  });

  const flowMeta = {
    label: 'Order After Save',
    start: {
      object: 'Order', triggerType: 'RecordAfterSave', recordTriggerType: 'Update', filterLogic: 'and',
      filters: [
        { field: 'Status', operator: 'EqualTo', value: { stringValue: 'Activated' } },
        { field: 'Ext_Ref__c', operator: 'IsChanged', value: { booleanValue: true } },
      ],
    },
    recordUpdates: [{ name: 'Set_Flag', label: 'Set flag', inputAssignments: [{ field: 'X', value: { stringValue: 'SECRET_VALUE' } }] }],
    decisions: [{ name: 'Check', label: 'Check amount', rules: [{ conditions: [{ rightValue: { stringValue: 'SECRET_VALUE' } }] }] }],
    actionCalls: [{ name: 'Send_Mail', label: 'Send mail' }],
    variables: [{ name: 'varSecret', value: { stringValue: 'SECRET_VALUE' } }],
  };
  const flow = (def: Record<string, unknown>, meta: Record<string, unknown> = flowMeta) => (a: string[]) => {
    const q = soqlOf(a);
    if (q.includes('FROM FlowDefinition ')) return { records: [{ Id: '300000000000001AAA', DeveloperName: 'Order_After_Save', ...def }] };
    if (q.includes('FROM Flow WHERE')) return { records: [{ Status: 'Active', ProcessType: 'AutoLaunchedFlow', Metadata: meta }] };
    return { records: [] };
  };

  it('flow: reads the active version and lists elements without values', async () => {
    const { tools, log } = make(flow({ ActiveVersionId: '301000000000001AAA', LatestVersionId: '301000000000002AAA' }));
    const t = await tools.automationDetail('flow', 'Order', 'Order_After_Save');
    expect(log.filter(isTooling).map(soqlOf)).toEqual([
      "SELECT Id, DeveloperName, ActiveVersionId, LatestVersionId FROM FlowDefinition WHERE DeveloperName = 'Order_After_Save' LIMIT 1",
      "SELECT Status, ProcessType, Metadata FROM Flow WHERE Id = '301000000000001AAA'",
    ]);
    expect(t.rows).toEqual([
      ['Label', 'Order After Save'], ['API name', 'Order_After_Save'], ['Version', 'active'],
      ['Trigger object', 'Order'], ['Trigger', 'update'], ['When', 'after save'],
      ['Entry conditions', 'Status EqualTo Activated AND Ext_Ref__c IsChanged true'],
      ['Step: Send mail', 'action'], ['Step: Check amount', 'decision'], ['Step: Set flag', 'record update'],
    ]);
    expect(JSON.stringify(t)).not.toContain('SECRET_VALUE');
    expect(JSON.stringify(t)).not.toContain('varSecret');
    expect(tools.calls()).toBe(1);
  });

  it('flow without an active version uses the latest one and says inactive', async () => {
    const { tools, log } = make(flow({ ActiveVersionId: null, LatestVersionId: '301000000000002AAA' }));
    const t = await tools.automationDetail('flow', 'Order', 'Order_After_Save');
    expect(soqlOf(log.filter(isTooling)[1])).toBe("SELECT Status, ProcessType, Metadata FROM Flow WHERE Id = '301000000000002AAA'");
    expect(t.rows.find((r) => r[0] === 'Version')![1]).toBe('inactive (latest version)');
  });

  it('flow entry conditions on a blocked field are hidden; at most 40 steps', async () => {
    const meta = {
      ...flowMeta,
      start: { ...flowMeta.start, filters: [{ field: 'Leak__c', operator: 'EqualTo', value: { stringValue: 'x' } }, { field: 'Customer_Email__c', operator: 'IsNull', value: { booleanValue: false } }] },
      assignments: Array.from({ length: 45 }, (_, i) => ({ name: `A${i}`, label: `Assign ${i}` })),
    };
    const { tools } = make(flow({ ActiveVersionId: '301000000000001AAA' }, meta));
    const t = await tools.automationDetail('flow', 'Order', 'Order_After_Save');
    expect(t.rows.find((r) => r[0] === 'Entry conditions')![1]).toBe(HIDDEN);
    expect(t.rows.filter((r) => String(r[0]).startsWith('Step: '))).toHaveLength(40);
    expect(t.truncated).toBe(true);
  });

  it('flow on another object is not found', async () => {
    const { tools } = make(flow({ ActiveVersionId: '301000000000001AAA' }, { ...flowMeta, start: { ...flowMeta.start, object: 'Contact' } }));
    await expect(tools.automationDetail('flow', 'Order', 'Order_After_Save')).rejects.toMatchObject({ code: 'NO_DATA' });
  });

  it('trigger: never selects Body', async () => {
    const { tools, log } = make((a) => (soqlOf(a).includes('FROM ApexTrigger') ? { records: [{ Name: 'OrderTrigger', Status: 'Inactive', UsageAfterInsert: true, UsageAfterUndelete: true }] } : { records: [] }));
    const t = await tools.automationDetail('trigger', 'Order', 'OrderTrigger');
    expect(log.some((a) => soqlOf(a).includes('Body') || a.join(' ').includes('Body'))).toBe(false);
    expect(t.rows).toEqual([['Name', 'OrderTrigger'], ['Active', false], ['Events', 'after insert, after undelete']]);
  });

  it('a blocked Error field in the validation rule detail shows the hidden text (M5)', async () => {
    const { tools } = make((a) => {
      const q = soqlOf(a);
      if (q.includes('ValidationName = ')) return { records: [{ Id: '03d000000000001AAA', ValidationName: 'Check_Discount', Active: true }] };
      if (q.startsWith('SELECT Metadata')) return { records: [{ Metadata: { errorConditionFormula: 'Discount__c > 0.2', errorDisplayField: 'ContactId' } }] };
      return { records: [] };
    });
    const t = await tools.automationDetail('validation_rule', 'Quote', 'Check_Discount');
    expect(t.rows.find((r) => r[0] === 'Error field')![1]).toBe(HIDDEN);
    expect(t.kind).toBe('setup');
  });

  it('a flow filter whose value is an elementReference to a blocked field hides the entry conditions (M2)', async () => {
    const filters = (ref: string) => [{ field: 'Status', operator: 'EqualTo', value: { elementReference: ref } }];
    const leak = make(flow({ ActiveVersionId: '301000000000001AAA' }, { ...flowMeta, start: { ...flowMeta.start, filters: filters('$Record.Customer_Email__c') } }));
    const t1 = await leak.tools.automationDetail('flow', 'Order', 'Order_After_Save');
    expect(t1.rows.find((r) => r[0] === 'Entry conditions')![1]).toBe(HIDDEN);
    const ok = make(flow({ ActiveVersionId: '301000000000001AAA' }, { ...flowMeta, start: { ...flowMeta.start, filters: filters('$Record.Ext_Ref__c') } }));
    const t2 = await ok.tools.automationDetail('flow', 'Order', 'Order_After_Save');
    expect(t2.rows.find((r) => r[0] === 'Entry conditions')![1]).toBe('Status EqualTo $Record.Ext_Ref__c');
  });

  it('maps Salesforce rejections as automation() does (M3)', async () => {
    const thrower = (e: AppError) => make(() => { throw e; }).tools;
    await expect(thrower(new AppError('SF_UNAVAILABLE', 'x', { code: 'INVALID_TYPE' })).automationDetail('validation_rule', 'Quote', 'X'))
      .rejects.toMatchObject({ code: 'NO_ACCESS' });
    await expect(thrower(new AppError('SF_UNAVAILABLE', 'x', { code: 'INSUFFICIENT_ACCESS' })).automationDetail('trigger', 'Order', 'X'))
      .rejects.toMatchObject({ code: 'NO_ACCESS' });
    await expect(thrower(new AppError('SESSION_EXPIRED', 'x', { code: 'INVALID_SESSION_ID' })).automationDetail('flow', 'Order', 'X'))
      .rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    await expect(thrower(new AppError('SF_UNAVAILABLE', 'timed out')).automationDetail('flow', 'Order', 'X'))
      .rejects.toMatchObject({ code: 'SF_UNAVAILABLE' });
    await expect(make().tools.automationDetail('validation_rule', 'Quote', 'Nope')).rejects.toMatchObject({ code: 'NO_DATA' });
  });

  it('refuses bad kinds, names and blocked objects before any call', async () => {
    const { tools } = make();
    await expect(tools.automationDetail('class' as never, 'Order', 'X')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    await expect(tools.automationDetail('trigger', 'Order', "x' OR Name != '")).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    await expect(tools.automationDetail('trigger', 'Contact', 'X')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(tools.calls()).toBe(0);
  });
});

describe('describe technical', () => {
  it('adds required, formula, unique, externalId and defaultValue', async () => {
    const { tools } = make();
    const d = await tools.describe('Order', { technical: true });
    const by = Object.fromEntries(d.fields.map((x) => [x.name, x]));
    expect(by.Status).toMatchObject({ required: true, formula: null, unique: false, externalId: false, defaultValue: 'Draft' });
    expect(by.Total__c).toMatchObject({ required: false, formula: 'Amount__c * 2' });
    expect(by.Ext_Ref__c).toMatchObject({ unique: true, externalId: true, required: false });
    expect(by.IsFlag__c).toMatchObject({ required: false, defaultValue: 'false' });
    expect(by.Leak__c.formula).toBe(HIDDEN);
    expect(by.Id.required).toBe(false);
  });

  it('without technical the output is exactly today\'s shape', async () => {
    const { tools } = make();
    const d = await tools.describe('Order');
    const plain = (name: string, type: string) => ({
      name, label: name, type, referenceTo: [], relationshipName: null, filterable: true, sortable: true, polymorphic: false, nameField: false,
    });
    expect(d).toStrictEqual({
      name: 'Order', label: 'Order',
      fields: [
        plain('Id', 'id'), plain('Status', 'string'), plain('Total__c', 'currency'), plain('Ext_Ref__c', 'string'),
        plain('IsFlag__c', 'boolean'), plain('Leak__c', 'string'),
      ],
    });
  });
});
