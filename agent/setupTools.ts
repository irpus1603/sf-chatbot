// Read-only setup tools for technical users: object relationships, automation lists and details.
// Only SELECT queries; ApexTrigger Body is never selected. Free text is scrubbed; blocked objects never appear.
import { AppError } from '@/server/types';
import { API_NAME } from '../src/server/sf/records';
import { isBlockedField, isBlockedObject, scrubText, type FieldMeta } from './policy';
import type { Describe } from './query';
import type { Cell, Table } from './sfTools';

export type FieldTech = {
  nillable: boolean; createable: boolean; calculatedFormula: string | null; unique: boolean; externalId: boolean;
  defaultValue: unknown; defaultValueFormula: string | null; cascadeDelete: boolean; relationshipOrder: number | null;
};
export type ChildRel = { childSObject: string; field: string; relationshipName: string | null; cascadeDelete: boolean; deprecatedAndHidden: boolean };
export type FullDescribe = Describe & { searchable: boolean; tech: Map<string, FieldTech>; childRelationships: ChildRel[] };

export type AutomationKind = 'validation_rules' | 'flows' | 'triggers' | 'workflow_rules' | 'approvals';
export type DetailKind = 'validation_rule' | 'flow' | 'trigger';
type Rec = Record<string, unknown>;
// request: one Salesforce call, timed but not counted (the caller counts each setup tool once).
// base: the REST prefix, e.g. /services/data/v62.0.
export type SetupDeps = {
  describeAll: (o: string) => Promise<FullDescribe>; request: (args: string[]) => Promise<unknown>; extra: Set<string>; base: string;
};

export const HIDDEN_FORMULA = 'hidden: uses a personal-data field';
const KINDS: AutomationKind[] = ['validation_rules', 'flows', 'triggers', 'workflow_rules', 'approvals'];
const MAX_ROWS = 30;
const MAX_LINKS = 25;
const MAX_STEPS = 40;
export const SF_ID = /^[a-zA-Z0-9]{15,18}$/;
const NO_ACCESS_NOTE = 'not readable with your access';
// System children that would crowd out business objects in object_map (dropped before the cap).
// Case-sensitive on the API name's suffix; custom objects (__c) never match.
const SYSTEM_CHILD_SUFFIX = /(Share|Feed|ChangeEvent|History)$/;
const SYSTEM_CHILDREN = new Set([
  'ContentDocumentLink', 'AttachedContentDocument', 'CombinedAttachment', 'Note', 'NoteAndAttachment', 'Task', 'Event', 'OpenActivity',
  'ActivityHistory', 'ProcessInstance', 'ProcessInstanceHistory', 'TopicAssignment', 'EntitySubscription', 'FeedItem', 'RecordAction',
  'DuplicateRecordItem',
]);
// Audit lookups to User; OwnerId is kept.
const AUDIT_FIELDS = new Set(['CreatedById', 'LastModifiedById']);
const isSystemChild = (o: string) => SYSTEM_CHILDREN.has(o) || SYSTEM_CHILD_SUFFIX.test(o);
// Core sales objects first (in this order), then custom objects, then the rest; stable inside each group.
// Column 2 is the related object.
const CORE_ORDER = [
  'Opportunity', 'Quote', 'Order', 'Contract', 'OpportunityLineItem', 'QuoteLineItem', 'OrderItem', 'Account', 'Contact', 'Case', 'Asset',
  'Product2', 'Pricebook2',
];
const rank = (r: Cell[]) => {
  const o = String(r[2]);
  const i = CORE_ORDER.indexOf(o);
  return i >= 0 ? i : /__c$/i.test(o) ? CORE_ORDER.length : CORE_ORDER.length + 1;
};
const coreFirst = (rows: Cell[][]) => rows.map((r, i) => ({ r, i, k: rank(r) })).sort((x, y) => x.k - y.k || x.i - y.i).map((x) => x.r);
const bad = (msg: string) => new AppError('INVALID_TOOL_INPUT', msg);
const str = (v: unknown): Cell => (typeof v === 'string' ? scrubText(v) : v === undefined ? null : (v as Cell));
const col = (label: string) => ({ field: label, label, type: 'string' });

const synthetic = (name: string): FieldMeta => ({
  name, label: name, type: 'string', referenceTo: [], relationshipName: null, filterable: false, sortable: false, polymorphic: false, nameField: false,
});

// A formula "names a blocked field" when any identifier token in it (string literals removed) is:
//  - a field of the object that isBlockedField (incl. admin blockedFields), or that looks up a blocked object;
//  - a path (Rel.Field, Rel__r.Field, $Record.Rel.Field, $Record__Prior.Rel.Field) whose relationship or object
//    is blocked, or whose last part is blocked for the object it ends on. A hop resolves through the object's
//    describe (first hop only) or, later, only when it is a User relationship (Owner, CreatedBy,
//    LastModifiedBy, any *By), which then applies the USER_FIELDS whitelist. A hop that cannot be resolved hides;
//  - a global ($User.Email, $Organization.Phone): the last part is checked as a field of that object
//    (User allows only USER_FIELDS);
//  - an unknown single token that is blocked by name (functions such as ISBLANK pass).
// Conservative on purpose: when in doubt, hide.
const USER_REL = /^(owner|\w*by)$/i;
export function namesBlockedField(text: string, d: Describe, extra: Set<string>): boolean {
  const code = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, ' ');
  const lower = new Map<string, FieldMeta>();
  for (const f of d.fields.values()) {
    if (f.relationshipName) lower.set(f.relationshipName.toLowerCase(), f);
    lower.set(f.name.toLowerCase(), f);
  }
  for (const token of code.match(/\$?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/g) ?? []) {
    let parts = token.split('.');
    let object = d.name;
    if (parts[0].startsWith('$')) {
      if (/^\$record(__prior)?$/i.test(parts[0])) parts = parts.slice(1);
      else if (parts.length === 1) continue;
      else { object = parts[0].slice(1); parts = parts.slice(1); }
    }
    if (!parts.length) continue;
    if (parts.length === 1) {
      const m = object === d.name ? lower.get(parts[0].toLowerCase()) : undefined;
      if (m ? isBlockedField(d.name, m, extra) || m.referenceTo.some(isBlockedObject) : isBlockedField(object, synthetic(parts[0]), extra)) return true;
      continue;
    }
    let objects = [object];
    for (const seg of parts.slice(0, -1)) {
      const m = objects.length === 1 && objects[0] === d.name ? lower.get(seg.toLowerCase()) : undefined;
      const targets = m?.referenceTo.length ? m.referenceTo : USER_REL.test(seg) ? ['User'] : null;
      if (!targets || targets.some(isBlockedObject) || (m && isBlockedField(d.name, m, extra))) return true;
      objects = targets;
    }
    const last = synthetic(parts[parts.length - 1]);
    if (objects.some((o) => isBlockedField(o, last, extra))) return true;
  }
  return false;
}
export const safeFormula = (text: unknown, d: Describe, extra: Set<string>): string | null =>
  typeof text !== 'string' || !text ? null : namesBlockedField(text, d, extra) ? HIDDEN_FORMULA : scrubText(text);

export const checkObject = (object: unknown): string => {
  if (typeof object !== 'string' || !API_NAME.test(object) || isBlockedObject(object)) throw bad('Object is not available for lookup');
  return object;
};
export const isRefusal = (e: unknown) =>
  e instanceof AppError && (e.code === 'NO_ACCESS' || typeof (e.detail as { code?: unknown } | undefined)?.code === 'string');
export const isExpired = (e: unknown) => e instanceof AppError && e.code === 'SESSION_EXPIRED';
const noAccess = () => new AppError('NO_ACCESS', 'Setup information is not readable with your access');
const WHEN: Record<string, string> = { RecordBeforeSave: 'before save', RecordAfterSave: 'after save', RecordBeforeDelete: 'before delete' };
const when = (v: unknown): Cell => (typeof v === 'string' ? (WHEN[v] ?? v) : null);
const lowerStr = (v: unknown): Cell => (typeof v === 'string' ? v.toLowerCase() : null);
const EVENTS: [string, string][] = [
  ['UsageBeforeInsert', 'before insert'], ['UsageAfterInsert', 'after insert'], ['UsageBeforeUpdate', 'before update'],
  ['UsageAfterUpdate', 'after update'], ['UsageBeforeDelete', 'before delete'], ['UsageAfterDelete', 'after delete'],
  ['UsageAfterUndelete', 'after undelete'],
];
const events = (r: Rec) => EVENTS.filter(([k]) => r[k] === true).map(([, v]) => v).join(', ');
// Flow element arrays (a whitelist: variables, formulas and constants are never listed).
const STEP_TYPES: Record<string, string> = {
  actionCalls: 'action', apexPluginCalls: 'apex plugin call', assignments: 'assignment', collectionProcessors: 'collection processor',
  customErrors: 'custom error', decisions: 'decision', loops: 'loop', orchestratedStages: 'orchestrated stage',
  recordCreates: 'record create', recordDeletes: 'record delete', recordLookups: 'record lookup', recordRollbacks: 'record rollback',
  recordUpdates: 'record update', screens: 'screen', steps: 'step', subflows: 'subflow', transforms: 'transform', waits: 'wait',
};
const TRIGGER_FIELDS = 'Name, Status, UsageBeforeInsert, UsageAfterInsert, UsageBeforeUpdate, UsageAfterUpdate, UsageBeforeDelete, UsageAfterDelete, UsageAfterUndelete';

export function createSetupTools(deps: SetupDeps) {
  const { request, extra, base } = deps;
  const tooling = async (q: string): Promise<Rec[]> => {
    const body = (await request(['api', 'request', 'rest', `${base}/tooling/query?q=${encodeURIComponent(q)}`])) as { records?: Rec[] } | null;
    return body?.records ?? [];
  };
  const data = async (q: string): Promise<Rec[]> => ((await request(['data', 'query', '-q', q])) as { records?: Rec[] } | null)?.records ?? [];

  // Trigger, workflow and approval tables are keyed by the object name, or for a custom object its DurableId.
  const tableKey = async (object: string): Promise<string> => {
    if (!object.includes('__')) return object;
    const id = (await tooling(`SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = '${object}'`))[0]?.DurableId;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_]{1,80}$/.test(id)) throw new AppError('NO_DATA', `No object named ${object}`);
    return id;
  };

  async function objectMap(object: string): Promise<Table & { kind: 'object_map' }> {
    const d = await deps.describeAll(checkObject(object));
    const out: Cell[][] = [];
    for (const f of d.fields.values()) {
      if (f.name === 'Id' || AUDIT_FIELDS.has(f.name) || !f.referenceTo.length || isBlockedField(d.name, f, extra)) continue;
      const t = d.tech.get(f.name);
      const kind = typeof t?.relationshipOrder === 'number' || t?.cascadeDelete === true ? 'master-detail' : 'lookup';
      for (const to of f.referenceTo) if (!isBlockedObject(to)) out.push(['outgoing', f.name, to, kind, f.relationshipName]);
    }
    const inc: Cell[][] = [];
    for (const c of d.childRelationships) {
      if (!c.relationshipName || c.deprecatedAndHidden || isBlockedObject(c.childSObject) || isSystemChild(c.childSObject)) continue;
      inc.push(['incoming', c.field, c.childSObject, c.cascadeDelete ? 'master-detail' : 'lookup', c.relationshipName]);
    }
    return {
      kind: 'object_map',
      title: `${scrubText(d.label)} relationships`,
      object: d.name,
      columns: ['Direction', 'Field', 'Related object', 'Relationship', 'Relationship name'].map(col),
      rows: [...coreFirst(out).slice(0, MAX_LINKS), ...coreFirst(inc).slice(0, MAX_LINKS)],
      truncated: out.length > MAX_LINKS || inc.length > MAX_LINKS,
    };
  }

  const list = (title: string, object: string, labels: string[], recs: Rec[], row: (r: Rec) => Cell[]): Table => ({
    kind: 'setup', title, object, columns: labels.map(col), rows: recs.slice(0, MAX_ROWS).map(row), truncated: recs.length > MAX_ROWS,
  });
  // The field a validation rule shows its error on; a blocked field shows the hidden text instead of its name.
  // Without the object's describe it cannot be checked, so it is hidden (fails closed).
  const errorField = (v: unknown, d: Describe | null): Cell =>
    typeof v !== 'string' || !v ? str(v) : d ? safeFormula(v, d, extra) : HIDDEN_FORMULA;
  type Spec = { title: string; labels: string[]; fetch: (o: string, key: () => Promise<string>) => Promise<Rec[]>; row: (r: Rec, d: Describe | null) => Cell[] };
  const SPEC: Record<AutomationKind, Spec> = {
    validation_rules: {
      title: 'Validation rules', labels: ['Name', 'Active', 'Error field', 'Description'],
      fetch: (o) => tooling(`SELECT Id, ValidationName, Active, ErrorDisplayField, Description FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = '${o}' ORDER BY ValidationName LIMIT 31`),
      row: (r, d) => [str(r.ValidationName), r.Active === true, errorField(r.ErrorDisplayField, d), str(r.Description)],
    },
    flows: {
      title: 'Record-triggered flows', labels: ['Label', 'API name', 'Active', 'Trigger', 'When', 'Type'],
      fetch: (o) => data(`SELECT ApiName, Label, IsActive, TriggerType, RecordTriggerType, ProcessType, ActiveVersionId, LatestVersionId FROM FlowDefinitionView WHERE TriggerObjectOrEvent.QualifiedApiName = '${o}' ORDER BY Label LIMIT 31`),
      row: (r) => [str(r.Label), str(r.ApiName), r.IsActive === true, lowerStr(r.RecordTriggerType), when(r.TriggerType), str(r.ProcessType)],
    },
    triggers: {
      title: 'Apex triggers', labels: ['Name', 'Active', 'Events'],
      fetch: async (_o, key) => tooling(`SELECT ${TRIGGER_FIELDS} FROM ApexTrigger WHERE TableEnumOrId = '${await key()}' ORDER BY Name LIMIT 31`),
      row: (r) => [str(r.Name), r.Status === 'Active', events(r)],
    },
    workflow_rules: {
      title: 'Workflow rules', labels: ['Name'],
      fetch: async (_o, key) => tooling(`SELECT Id, Name FROM WorkflowRule WHERE TableEnumOrId = '${await key()}' ORDER BY Name LIMIT 31`),
      row: (r) => [str(r.Name)],
    },
    approvals: {
      title: 'Approval processes', labels: ['Name', 'API name', 'Active'],
      fetch: async (_o, key) => data(`SELECT Name, DeveloperName, State, Type FROM ProcessDefinition WHERE TableEnumOrId = '${await key()}' ORDER BY Name LIMIT 31`),
      row: (r) => [str(r.Name), str(r.DeveloperName), r.State === 'Active'],
    },
  };

  async function automation(object: string, kinds?: AutomationKind[]): Promise<Table[]> {
    checkObject(object);
    const ks = kinds?.length ? [...new Set(kinds)] : KINDS;
    if (ks.some((k) => !KINDS.includes(k))) throw bad('Unknown automation kind');
    let keyP: Promise<string> | undefined;
    const key = () => (keyP ??= tableKey(object));
    const settled = await Promise.allSettled(ks.map((k) => SPEC[k].fetch(object, key)));
    const failed = settled.flatMap((s) => (s.status === 'rejected' ? [s.reason as unknown] : []));
    const expired = failed.find(isExpired);
    if (expired) throw expired;
    if (failed.length && failed.length === ks.length) {
      if (failed.some(isRefusal)) throw noAccess();
      throw failed[0];
    }
    // The describe (cached) is read only when needed: to check Error fields, or for the summary's label.
    let dP: Promise<Describe | null> | undefined;
    const describe = () => (dP ??= deps.describeAll(object).catch((e: unknown) => { if (isExpired(e)) throw e; return null; }));
    const needsDescribe = ks.some((k, i) => k === 'validation_rules' && settled[i].status === 'fulfilled' && (settled[i] as PromiseFulfilledResult<Rec[]>).value.length > 0);
    const d = needsDescribe ? await describe() : null;
    // A kind with no rows and no note is left out, so the answer's table cap keeps the kinds that matter.
    const tables = ks.flatMap((k, i): Table[] => {
      const s = settled[i];
      const { title, labels, row } = SPEC[k];
      if (s.status === 'rejected') return [{ ...list(`${title} on ${object}`, object, labels, [], (r) => row(r, d)), note: NO_ACCESS_NOTE }];
      return s.value.length ? [list(`${title} on ${object}`, object, labels, s.value, (r) => row(r, d))] : [];
    });
    if (tables.length) return tables;
    const label = (await describe())?.label;
    return [{
      kind: 'setup',
      title: `Automation on ${typeof label === 'string' && label ? scrubText(label) : object}`,
      object,
      // Count is typed string: an int column would put 0 in the number-leak set and force a rewrite for "0 flows" (R11).
      columns: [col('Kind'), col('Count')],
      rows: ks.map((k) => [SPEC[k].title, 0]),
      truncated: false,
    }];
  }

  const flowValue = (v: unknown): string => {
    if (!v || typeof v !== 'object') return '';
    const x = Object.values(v as Rec).find((y) => y !== null && y !== undefined);
    return typeof x === 'string' ? scrubText(x) : x === undefined ? '' : String(x);
  };
  // A value that references another element ($Record.Field, a variable) is checked like a formula.
  const refOf = (v: unknown): string | null => {
    const r = v && typeof v === 'object' ? (v as Rec).elementReference : undefined;
    return typeof r === 'string' ? r : null;
  };
  const entryConditions = (start: Rec, d: Describe): string => {
    const filters = Array.isArray(start.filters) ? (start.filters as Rec[]) : [];
    if (!filters.length) return safeFormula(start.filterFormula, d, extra) ?? 'none';
    if (filters.some((f) => typeof f.field !== 'string' || namesBlockedField(f.field, d, extra))) return HIDDEN_FORMULA;
    if (filters.some((f) => { const r = refOf(f.value); return r !== null && namesBlockedField(r, d, extra); })) return HIDDEN_FORMULA;
    const conds = filters.map((f) => `${f.field} ${String(f.operator ?? '')} ${flowValue(f.value)}`.trim());
    const logic = typeof start.filterLogic === 'string' ? start.filterLogic.trim() : 'and';
    if (/^(and|or)$/i.test(logic)) return conds.join(` ${logic.toUpperCase()} `);
    return scrubText(logic.replace(/\d+/g, (n) => (conds[Number(n) - 1] !== undefined ? `(${conds[Number(n) - 1]})` : n)));
  };

  // Salesforce rejections map as in automation(): SESSION_EXPIRED is rethrown, a refusal or a coded
  // rejection (INVALID_TYPE, ...) becomes NO_ACCESS; anything else (NO_DATA, network) passes through.
  async function automationDetail(kind: DetailKind, object: string, name: string): Promise<Table> {
    if (!['validation_rule', 'flow', 'trigger'].includes(kind)) throw bad('Unknown automation kind');
    checkObject(object);
    if (typeof name !== 'string' || !API_NAME.test(name)) throw bad('Invalid name');
    try {
      return await readDetail(kind, object, name);
    } catch (e) {
      if (isExpired(e) || !isRefusal(e)) throw e;
      throw noAccess();
    }
  }

  async function readDetail(kind: DetailKind, object: string, name: string): Promise<Table> {
    const notFound = () => new AppError('NO_DATA', `No ${kind} named ${name} on ${object}`);
    const rows: Cell[][] = [];
    let truncated = false;
    if (kind === 'validation_rule') {
      const r = (await tooling(`SELECT Id, ValidationName, Active FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = '${object}' AND ValidationName = '${name}' LIMIT 1`))[0];
      if (!r || typeof r.Id !== 'string' || !SF_ID.test(r.Id)) throw notFound();
      const md = ((await tooling(`SELECT Metadata FROM ValidationRule WHERE Id = '${r.Id}'`))[0]?.Metadata ?? {}) as Rec;
      const d = await deps.describeAll(object);
      rows.push(
        ['Name', str(r.ValidationName)], ['Active', (md.active ?? r.Active) === true], ['Error field', errorField(md.errorDisplayField, d)],
        ['Condition', safeFormula(md.errorConditionFormula, d, extra)], ['Error message', str(md.errorMessage)], ['Description', str(md.description)],
      );
    } else if (kind === 'flow') {
      const def = (await tooling(`SELECT Id, DeveloperName, ActiveVersionId, LatestVersionId FROM FlowDefinition WHERE DeveloperName = '${name}' LIMIT 1`))[0];
      const active = typeof def?.ActiveVersionId === 'string';
      const vid = active ? def.ActiveVersionId : def?.LatestVersionId;
      if (typeof vid !== 'string' || !SF_ID.test(vid)) throw notFound();
      const md = ((await tooling(`SELECT Status, ProcessType, Metadata FROM Flow WHERE Id = '${vid}'`))[0]?.Metadata ?? {}) as Rec;
      const start = (md.start ?? {}) as Rec;
      // Only flows that start on the asked object (never one on a blocked object).
      if (typeof start.object !== 'string' || start.object.toLowerCase() !== object.toLowerCase()) throw notFound();
      const d = await deps.describeAll(object);
      rows.push(
        ['Label', str(md.label ?? def.DeveloperName)], ['API name', str(def.DeveloperName)], ['Version', active ? 'active' : 'inactive (latest version)'],
        ['Trigger object', d.name], ['Trigger', lowerStr(start.recordTriggerType)], ['When', when(start.triggerType)],
        ['Entry conditions', entryConditions(start, d)],
      );
      const steps: Cell[][] = [];
      for (const [k, type] of Object.entries(STEP_TYPES)) {
        for (const e of Array.isArray(md[k]) ? (md[k] as Rec[]) : []) steps.push([`Step: ${str(e.label ?? e.name) ?? ''}`, type]);
      }
      rows.push(...steps.slice(0, MAX_STEPS));
      truncated = steps.length > MAX_STEPS;
    } else {
      const r = (await tooling(`SELECT ${TRIGGER_FIELDS} FROM ApexTrigger WHERE TableEnumOrId = '${await tableKey(object)}' AND Name = '${name}' LIMIT 1`))[0];
      if (!r) throw notFound();
      rows.push(['Name', str(r.Name)], ['Active', r.Status === 'Active'], ['Events', events(r)]);
    }
    return { kind: 'setup', title: `${name} (${kind.replace('_', ' ')})`, object, columns: [col('Item'), col('Value')], rows, truncated };
  }

  return { objectMap, automation, automationDetail };
}
