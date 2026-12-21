// Read-only Salesforce tools for the agent. Every call goes through the injectable `run`.
import type { Config } from '@/server/config';
import { runSf } from '@/server/sf/cli';
import { AppError, type UserCtx } from '@/server/types';
import { API_NAME } from '../src/server/sf/records';
import { isBlockedField, isBlockedObject, scrubText, type FieldMeta } from './policy';
import { buildAgentQuery, type Describe, type QueryInput } from './query';

export type Cell = string | number | boolean | null;
export type Table = {
  title: string;
  object: string;
  columns: { field: string; label: string; type: string }[];
  rows: Cell[][];
  truncated: boolean;
};

const TTL_MS = 10 * 60 * 1000;
const MAX_FIND = 20;
const MAX_SEARCH_OBJECTS = 5;
const DEFAULT_SEARCH_OBJECTS = ['Order', 'Account', 'Quote', 'Opportunity'];
const RECORD_ID = /^[a-zA-Z0-9]{15,18}$/;
const SOSL_RESERVED = /[?&|!{}[\]()^~*:\\"'+-]/g;
const HISTORY_LIMIT = 20;

const cache = new Map<string, { at: number; value: Describe & { searchable: boolean } }>();
const globalCache = new Map<string, { at: number; value: { name?: unknown; label?: unknown; queryable?: unknown }[] }>();
const bad = (msg: string) => new AppError('INVALID_TOOL_INPUT', msg);

const cell = (v: unknown): Cell =>
  v === null || v === undefined ? null : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : JSON.stringify(v);
const byPath = (r: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), r);

type RawField = {
  name?: unknown; label?: unknown; type?: unknown; referenceTo?: unknown; relationshipName?: unknown;
  filterable?: unknown; sortable?: unknown; polymorphicForeignKey?: unknown; nameField?: unknown;
};

export function createSfTools(cfg: Config, ctx: UserCtx, opts: { cacheKey: string; extra: Set<string>; run?: typeof runSf }) {
  const run = opts.run ?? runSf;
  let count = 0;
  const base = `/services/data/${cfg.sfApiVersion}`;
  const rest = async (path: string): Promise<unknown> => {
    count++;
    return run(cfg, ctx, ['api', 'request', 'rest', path], { raw: true });
  };
  const soql = async (q: string): Promise<{ records?: Record<string, unknown>[] } | null> => {
    count++;
    return (await run(cfg, ctx, ['data', 'query', '-q', q])) as { records?: Record<string, unknown>[] } | null;
  };

  // Internal describe: keeps ALL fields so buildAgentQuery applies the block rules itself.
  async function describeAll(object: string): Promise<Describe & { searchable: boolean }> {
    if (!API_NAME.test(object)) throw bad('Invalid object');
    const key = `${opts.cacheKey}\n${object}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    const body = (await rest(`${base}/sobjects/${object}/describe`)) as { name?: unknown; label?: unknown; queryable?: unknown; searchable?: unknown; fields?: RawField[] } | null;
    const fields = new Map<string, FieldMeta>();
    for (const f of body?.fields ?? []) {
      if (typeof f.name !== 'string') continue;
      const referenceTo = Array.isArray(f.referenceTo) ? f.referenceTo.filter((x): x is string => typeof x === 'string') : [];
      fields.set(f.name, {
        name: f.name,
        label: typeof f.label === 'string' ? f.label : f.name,
        type: typeof f.type === 'string' ? f.type : 'string',
        referenceTo,
        relationshipName: typeof f.relationshipName === 'string' ? f.relationshipName : null,
        filterable: f.filterable === true,
        sortable: f.sortable === true,
        polymorphic: referenceTo.length > 1 || f.polymorphicForeignKey === true,
        nameField: f.nameField === true,
      });
    }
    const value: Describe & { searchable: boolean } = {
      name: typeof body?.name === 'string' ? body.name : object,
      label: typeof body?.label === 'string' ? body.label : object,
      queryable: body?.queryable === true,
      searchable: body?.searchable !== false,
      fields,
    };
    cache.set(key, { at: Date.now(), value });
    return value;
  }

  type Sobject = { name?: unknown; label?: unknown; queryable?: unknown };
  const globalList = async (): Promise<Sobject[]> => {
    const hit = globalCache.get(opts.cacheKey);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
    const body = (await rest(`${base}/sobjects`)) as { sobjects?: Sobject[] } | null;
    const value = body?.sobjects ?? [];
    globalCache.set(opts.cacheKey, { at: Date.now(), value });
    return value;
  };

  async function findObjects(text: string): Promise<{ name: string; label: string }[]> {
    const t = String(text ?? '').trim().toLowerCase();
    const out: { name: string; label: string }[] = [];
    for (const o of await globalList()) {
      if (typeof o.name !== 'string' || o.queryable !== true || isBlockedObject(o.name)) continue;
      const label = typeof o.label === 'string' ? o.label : o.name;
      if (t && !o.name.toLowerCase().includes(t) && !label.toLowerCase().includes(t)) continue;
      out.push({ name: o.name, label });
      if (out.length >= MAX_FIND) break;
    }
    return out;
  }

  async function describe(object: string): Promise<{ name: string; label: string; fields: FieldMeta[] }> {
    if (typeof object !== 'string' || !API_NAME.test(object) || isBlockedObject(object)) throw bad('Object is not available for lookup');
    const d = await describeAll(object);
    return { name: d.name, label: d.label, fields: [...d.fields.values()].filter((f) => !isBlockedField(d.name, f, opts.extra)) };
  }

  async function query(input: QueryInput): Promise<Table> {
    const q = await buildAgentQuery(input, describeAll, opts.extra);
    const res = await soql(q.soql);
    const recs = res?.records ?? [];
    const d = await describeAll(input.object);
    return {
      title: d.label,
      object: d.name,
      columns: q.columns,
      rows: recs.map((r) => q.columns.map((c) => cell(byPath(r, c.field)))),
      truncated: recs.length >= q.limit,
    };
  }

  async function search(text: string, objects?: string[]): Promise<Table[]> {
    const raw = String(text ?? '').trim();
    if (raw.length < 2 || raw.length > 100) throw bad('Search text must be 2 to 100 characters');
    if (scrubText(raw) !== raw) throw bad('Searching by email or phone is not allowed');
    const names = objects && objects.length ? objects : DEFAULT_SEARCH_OBJECTS;
    if (names.length > MAX_SEARCH_OBJECTS) throw bad(`At most ${MAX_SEARCH_OBJECTS} objects per search`);
    // Blocked objects are dropped from the default list and refused when asked for explicitly.
    const targets: { name: string; nameField: string; label: string; fields: Map<string, FieldMeta> }[] = [];
    for (const n of names) {
      if (typeof n !== 'string' || !API_NAME.test(n)) throw bad('Invalid object');
      if (isBlockedObject(n)) continue;
      let d: Describe & { searchable: boolean };
      try {
        d = await describeAll(n);
      } catch (e) {
        if (e instanceof AppError && e.code === 'NO_ACCESS') continue;
        throw e;
      }
      if (!d.queryable || !d.searchable) continue;
      const nf = [...d.fields.values()].find((f) => f.nameField && !isBlockedField(d.name, f, opts.extra));
      if (!nf) continue;
      targets.push({ name: d.name, nameField: nf.name, label: d.label, fields: d.fields });
    }
    if (!targets.length) throw bad('None of these objects can be searched');
    const escaped = raw.replace(SOSL_RESERVED, (c) => `\\${c}`);
    const sosl = `FIND {${escaped}} IN ALL FIELDS RETURNING ${targets.map((t) => `${t.name}(Id, ${t.nameField} LIMIT 10)`).join(', ')}`;
    const body = (await rest(`${base}/search?q=${encodeURIComponent(sosl)}`)) as { searchRecords?: Record<string, unknown>[] } | null;
    const recs = body?.searchRecords ?? [];
    const tables: Table[] = [];
    for (const t of targets) {
      const mine = recs.filter((r) => (r.attributes as { type?: unknown } | undefined)?.type === t.name);
      if (!mine.length) continue;
      const nameMeta = t.fields.get(t.nameField)!;
      tables.push({
        title: t.label,
        object: t.name,
        columns: [
          { field: 'Id', label: 'Id', type: 'id' },
          { field: t.nameField, label: nameMeta.label, type: nameMeta.type },
        ],
        rows: mine.map((r) => [cell(r.Id), cell(r[t.nameField])]),
        truncated: mine.length >= 10,
      });
    }
    return tables;
  }

  async function history(object: string, recordId: string): Promise<Table> {
    if (typeof object !== 'string' || !API_NAME.test(object) || isBlockedObject(object)) throw bad('Object is not available for lookup');
    if (typeof recordId !== 'string' || !RECORD_ID.test(recordId)) throw bad('Invalid record id');
    const candidates = /__c$/i.test(object) ? [object.replace(/__c$/i, '__History')] : [`${object}History`, `${object}FieldHistory`];
    const known = new Map((await globalList()).filter((o) => typeof o.name === 'string').map((o) => [(o.name as string).toLowerCase(), o]));
    const histName = candidates.find((c) => known.has(c.toLowerCase()));
    if (!histName) throw new AppError('NO_DATA', `No field history is tracked for ${object}`);
    const [hd, parent] = await Promise.all([describeAll(histName), describeAll(object)]);
    if (!hd.queryable) throw new AppError('NO_ACCESS', 'No access to this object');
    const parentField = [...hd.fields.values()].find((f) => f.referenceTo.some((r) => r.toLowerCase() === parent.name.toLowerCase()));
    if (!parentField) throw new AppError('NO_DATA', `No field history is tracked for ${object}`);
    const q = `SELECT Field, OldValue, NewValue, CreatedDate, CreatedBy.Name FROM ${hd.name} WHERE ${parentField.name} = '${recordId}' ORDER BY CreatedDate DESC LIMIT ${HISTORY_LIMIT}`;
    const res = await soql(q);
    const recs = res?.records ?? [];
    const lower = new Map<string, FieldMeta>();
    for (const f of parent.fields.values()) {
      if (f.relationshipName) lower.set(f.relationshipName.toLowerCase(), f);
    }
    for (const f of parent.fields.values()) lower.set(f.name.toLowerCase(), f);
    const allowed = (field: unknown): boolean => {
      if (typeof field !== 'string') return false;
      if (field === 'created') return true;
      const m = lower.get(field.toLowerCase());
      return !!m && !isBlockedField(parent.name, m, opts.extra);
    };
    const val = (v: unknown): Cell => {
      const c = cell(v);
      return typeof c === 'string' ? scrubText(c) : c;
    };
    const kept = recs.filter((r) => allowed(r.Field));
    return {
      title: `${parent.label} history`,
      object: hd.name,
      columns: [
        { field: 'Field', label: 'Field', type: 'string' },
        { field: 'OldValue', label: 'Old value', type: 'string' },
        { field: 'NewValue', label: 'New value', type: 'string' },
        { field: 'CreatedDate', label: 'Changed on', type: 'datetime' },
        { field: 'CreatedBy.Name', label: 'Changed by', type: 'string' },
      ],
      rows: kept.map((r) => [val(r.Field), val(r.OldValue), val(r.NewValue), val(r.CreatedDate), val(byPath(r, 'CreatedBy.Name'))]),
      truncated: recs.length >= HISTORY_LIMIT,
    };
  }

  return { findObjects, describe, query, search, history, calls: () => count };
}
