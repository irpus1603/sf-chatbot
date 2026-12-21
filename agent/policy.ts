// Personal-data policy for the Salesforce agent. Pure: no I/O.

export type FieldMeta = {
  name: string;
  label: string;
  type: string;
  referenceTo: string[];
  relationshipName: string | null;
  filterable: boolean;
  sortable: boolean;
  polymorphic: boolean;
  nameField: boolean;
  // Only on describe(object, { technical: true }) for technical users.
  required?: boolean;
  formula?: string | null;
  unique?: boolean;
  externalId?: boolean;
  defaultValue?: string | null;
};

/** The only User fields the agent may read (an employee naming a sales PIC). */
export const USER_FIELDS: ReadonlySet<string> = new Set(['Id', 'Name', 'Title', 'Department', 'IsActive']);

const BLOCKED_OBJECTS = new Set(
  [
    'Contact',
    'Lead',
    'Individual',
    'ContactPointEmail',
    'ContactPointPhone',
    'ContactPointAddress',
    'AccountContactRelation',
    'OpportunityContactRole',
    'CampaignMember',
  ].map((o) => o.toLowerCase()),
);
// Related system objects of a blocked object (ContactHistory, LeadShare, ...).
const BLOCKED_SUFFIX = /(history|share|feed|changeevent)$/;

// History objects of any parent (AccountHistory, OpportunityFieldHistory, Foo__History, ...): reachable
// only through the history tool, which applies the parent's field rules and scrubs values.
const HISTORY_OBJECT = /history$/;
const HISTORY_OTHER = new Set(['fieldhistoryarchive', 'feedtrackedchange']);

export function isBlockedObject(object: string): boolean {
  const lower = object.toLowerCase();
  if (HISTORY_OBJECT.test(lower) || HISTORY_OTHER.has(lower)) return true;
  const o = lower.replace(/__(c|x)$/, '');
  if (o.startsWith('person')) return true;
  if (BLOCKED_OBJECTS.has(o)) return true;
  const m = BLOCKED_SUFFIX.exec(o);
  return !!m && BLOCKED_OBJECTS.has(o.slice(0, m.index));
}

const BLOCKED_TYPES = new Set(['email', 'phone', 'encryptedstring', 'textarea', 'address', 'location', 'anytype']);

// Person-name fields on business objects. Fixed: admins cannot unblock them (Ruling Q).
const FIXED_BLOCKED_FIELDS = new Set(
  ['Quote.BillingName', 'Quote.ShippingName', 'Quote.QuoteToName', 'Case.SuppliedName', 'EmailMessage.FromName'].map((k) => k.toLowerCase()),
);

// Matched against normalised "name label": lower case, words split on _ and camelCase.
const BLOCKED_NAME = new RegExp(
  '\\b(?:birth\\w*|' +
    [
      'maiden',
      'dob',
      'gender',
      'religion',
      'national id',
      'nik',
      'ktp',
      'passport',
      'tax id',
      'npwp',
      'ssn',
      'id number',
      'id reference',
      'card number',
      'bank account',
      'salary',
      'personal email',
      'mobile',
      'home phone',
      'fax',
      'email',
      'phone',
    ].join('|') +
    ')\\b',
);

const ACCOUNT_PERSON_NAMES = new Set(['firstname', 'lastname', 'middlename', 'salutation', 'suffix']);
const ADDRESS_LAST = new Set(['street', 'city', 'state', 'country', 'latitude', 'longitude', 'address']);
const ADDRESS_LAST2 = new Set(['postal code', 'state code', 'country code', 'geocode accuracy']);

function words(s: string): string {
  return s
    .replace(/__[a-z]+$/i, '')
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function isBlockedField(object: string, f: FieldMeta, extra: Set<string>): boolean {
  if (isBlockedObject(object)) return true;
  if (object.toLowerCase() === 'user') return !USER_FIELDS.has(f.name);
  const key = `${object}.${f.name}`;
  if (extra.has(key)) return true;
  const lk = key.toLowerCase();
  if (FIXED_BLOCKED_FIELDS.has(lk)) return true;
  for (const e of extra) if (e.toLowerCase() === lk) return true;
  if (BLOCKED_TYPES.has(f.type.toLowerCase())) return true;
  if (/^person/i.test(f.name)) return true;
  if (object.toLowerCase() === 'account' && ACCOUNT_PERSON_NAMES.has(f.name.toLowerCase())) return true;
  const nw = words(f.name);
  const parts = nw.split(' ');
  if (ADDRESS_LAST.has(parts[parts.length - 1]) || ADDRESS_LAST2.has(parts.slice(-2).join(' '))) return true;
  return BLOCKED_NAME.test(`${nw} ${words(f.label)}`);
}

const HIDDEN = '[hidden]';
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const PLUS_PHONE = /\+(?:[\s\-()]*\d){8,}/g;
const ISO_DATE = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/;
const LONG_DIGITS = new RegExp(
  `(?<![A-Za-z0-9])${ISO_DATE.source}|(?<![A-Za-z0-9])\\d(?:[\\s\\-.()]*\\d){9,}(?![A-Za-z0-9])`,
  'g',
);
const ISO_START = new RegExp(`^${ISO_DATE.source}$`);

export function scrubText(s: string): string {
  return s
    .replace(EMAIL, HIDDEN)
    .replace(PLUS_PHONE, HIDDEN)
    .replace(LONG_DIGITS, (m) => (ISO_START.test(m) ? m : HIDDEN));
}
