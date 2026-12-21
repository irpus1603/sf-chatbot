import { describe, it, expect } from 'vitest';
import { isBlockedField, isBlockedObject, scrubText, USER_FIELDS, type FieldMeta } from './policy';

function f(name: string, label: string, type = 'string', over: Partial<FieldMeta> = {}): FieldMeta {
  return {
    name,
    label,
    type,
    referenceTo: [],
    relationshipName: null,
    filterable: true,
    sortable: true,
    polymorphic: false,
    nameField: false,
    ...over,
  };
}
const none = new Set<string>();

describe('isBlockedField', () => {
  it.each([
    ['Account', f('CPQ_Mother_Maiden_Name__c', 'Mother Maiden Name')],
    ['Account', f('CPQ_Customer_Id_Number__c', 'Customer Id Number')],
    ['Account', f('SFA_License_Number__c', 'ID Reference')],
    ['Account', f('SFA_VIP_Card_Number__c', 'VIP Card Number')],
    ['Account', f('Phone', 'Account Phone', 'phone')],
    ['Account', f('Description', 'Account Description', 'textarea')],
    ['Account', f('BillingStreet', 'Billing Street', 'textarea')],
    ['Account', f('BillingCity', 'Billing City')],
    ['Account', f('ShippingPostalCode', 'Shipping Zip/Postal Code')],
    ['Account', f('BillingAddress', 'Billing Address', 'address')],
    ['Account', f('PersonEmail', 'Email', 'email')],
    ['Account', f('Foo__c', 'Foo', 'encryptedstring')],
    ['Account', f('X__c', 'Date of Birth')],
    ['Account', f('Religion__c', 'Religion')],
    ['Account', f('NPWP__c', 'Tax ID')],
    ['Account', f('Bank_Account_No__c', 'Bank Account')],
    ['User', f('Email', 'Email', 'email')],
    ['User', f('Phone', 'Phone', 'phone')],
    ['User', f('ManagerId', 'Manager ID', 'reference')],
    ['Contact', f('Name', 'Full Name')],
    ['Account', f('NPWPNumber__c', 'Tax')],
    ['Account', f('IDNumber__c', 'Customer')],
    ['Account', f('KTPNumber__c', 'Customer')],
    ['Account', f('KTPNo__c', 'Customer')],
    ['Account', f('Birth__c', 'Foo')],
    ['Account', f('Birth_Year__c', 'Foo')],
    ['Account', f('Birthdate__c', 'Foo')],
    ['Account', f('Customer_Email__c', 'Contact')],
    ['Account', f('Phone_Number__c', 'Number')],
    ['AccountContactRelation', f('Id', 'ID', 'id')],
    ['OpportunityContactRole', f('Role', 'Role')],
    ['CampaignMember', f('Status', 'Status')],
    ['Account', f('FirstName', 'First Name')],
    ['Account', f('LastName', 'Last Name')],
    ['Account', f('MiddleName', 'Middle Name')],
    ['Account', f('Salutation', 'Salutation', 'picklist')],
    ['Account', f('Suffix', 'Suffix')],
  ])('blocks %s.%s', (obj, field) => {
    expect(isBlockedField(obj, field, none)).toBe(true);
  });

  it.each([
    ['Order', f('OrderNumber', 'Order Number')],
    ['Order', f('OrderReferenceNumber', 'Order Reference Number')],
    ['Order', f('PoNumber', 'PO Number')],
    ['Order', f('Status', 'Status', 'picklist')],
    ['Account', f('AccountNumber', 'SF Account ID')],
    ['Account', f('Account_Number_Id__c', 'Account Number Id')],
    ['Account', f('Name', 'Account Name')],
    ['Account', f('OwnerId', 'Owner ID', 'reference')],
    ['Order', f('EffectiveDate', 'Order Start Date', 'date')],
    ['User', f('Name', 'Full Name')],
    ['User', f('Title', 'Title')],
  ])('allows %s.%s', (obj, field) => {
    expect(isBlockedField(obj, field, none)).toBe(false);
  });

  it('blocks a field in the extra list', () => {
    const status = f('Status', 'Status', 'picklist');
    expect(isBlockedField('Order', status, new Set(['Order.Status']))).toBe(true);
    expect(isBlockedField('Order', status, new Set(['Order.Other']))).toBe(false);
  });

  it('blocks every field on a blocked object', () => {
    expect(isBlockedField('Lead', f('Status', 'Status'), none)).toBe(true);
  });

  it('allows only USER_FIELDS on User', () => {
    for (const n of USER_FIELDS) expect(isBlockedField('User', f(n, n), none)).toBe(false);
    expect(isBlockedField('User', f('Username', 'Username'), none)).toBe(true);
    expect(USER_FIELDS.has('Name')).toBe(true);
  });
});

describe('isBlockedObject', () => {
  it('blocks customer-person objects', () => {
    for (const o of ['Contact', 'Lead', 'Individual', 'ContactPointEmail', 'ContactPointPhone', 'ContactPointAddress', 'ContactHistory', 'PersonAccount']) {
      expect(isBlockedObject(o)).toBe(true);
    }
  });
  it('allows business objects', () => {
    for (const o of ['Order', 'Account', 'User', 'Quote']) expect(isBlockedObject(o)).toBe(false);
  });
  it('blocks every history object (reachable only through the history tool)', () => {
    for (const o of ['AccountHistory', 'OrderHistory', 'OpportunityFieldHistory', 'Foo__History', 'FieldHistoryArchive', 'FeedTrackedChange', 'orderhistory']) {
      expect(isBlockedObject(o)).toBe(true);
    }
  });
});

describe('fixed blocks', () => {
  it('blocks anyType fields (history OldValue/NewValue)', () => {
    expect(isBlockedField('Order', f('Value__c', 'Value', 'anyType'), none)).toBe(true);
  });
  it.each([
    ['Quote', 'BillingName'], ['Quote', 'ShippingName'], ['Quote', 'QuoteToName'], ['Case', 'SuppliedName'], ['EmailMessage', 'FromName'],
  ])('blocks person-name field %s.%s with no admin setting', (obj, name) => {
    expect(isBlockedField(obj, f(name, name), none)).toBe(true);
  });
});

describe('scrubText', () => {
  it('hides email and phone but keeps an 8-digit order number', () => {
    const out = scrubText('mail a.b@x.co or +62 812-3456-7890 order 00012345');
    expect(out).not.toContain('a.b@x.co');
    expect(out).not.toContain('812');
    expect(out).toContain('[hidden]');
    expect(out).toContain('00012345');
  });
  it('hides plain local phone numbers', () => {
    expect(scrubText('call 081234567890')).toBe('call [hidden]');
    expect(scrubText('call 0812-3456-7890 now')).toBe('call [hidden] now');
  });
  it('keeps ISO dates, times and Salesforce ids', () => {
    expect(scrubText('on 2026-12-21 10:30 for 801000000012345AAA')).toBe('on 2026-12-21 10:30 for 801000000012345AAA');
  });
  it('hides a phone that directly follows an ISO date', () => {
    expect(scrubText('Created 2026-12-21 081234567890 ok')).toBe('Created 2026-12-21 [hidden] ok');
    expect(scrubText('at 2026-12-21 10:30 ok')).toBe('at 2026-12-21 10:30 ok');
  });
  it('leaves plain text alone', () => {
    expect(scrubText('Order 00012345 is Activated')).toBe('Order 00012345 is Activated');
  });
});
