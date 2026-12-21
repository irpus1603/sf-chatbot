import type { Config } from '@/server/config';
import { AppError, type UserCtx } from '@/server/types';
import { readCatalog } from '@/server/catalog/store';
import { runSf } from './cli';
import { soqlEscape, soqlString as soqlStr } from './soql';

export type LookupOp = 'equals' | 'notEqual' | 'contains' | 'greaterThan' | 'lessThan' | 'in';
export type LookupInput = {
  object: string;
  fields: string[];
  filters?: { field: string; operator: LookupOp; value: string | string[] }[];
  order_by?: { field: string; direction: 'asc' | 'desc' };
  limit?: number;
};
export type LookupResult = {
  object: string;
  objectLabel: string;
  columns: { field: string; label: string; type: string }[];
  rows: (string | number | boolean | null)[][];
  droppedFields: string[];
  total: number;
  /** The row limit the query used; rows.length reaching it means there may be more. */
  limit?: number;
};

const TTL_MS = 300_000;
const MAX_LIMIT = 25;
const DEFAULT_LIMIT = 10;
const MAX_IN = 20;
export const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
export const NUMERIC = new Set(['int', 'double', 'currency', 'percent', 'long']);
const NUM_RE = /^-?\d+(\.\d+)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const bad = (msg: string) => new AppError('INVALID_TOOL_INPUT', msg);

// LIKE additionally treats % and _ as wildcards.
export const likeStr = (s: string) => `'%${soqlEscape(s).replace(/[%_]/g, '\\$&')}%'`;

export function literal(field: string, type: string, v: string): string {
  if (NUMERIC.has(type)) {
    if (!NUM_RE.test(v)) throw bad(`Value for "${field}" must be a number`);
    return v;
  }
  if (type === 'boolean') {
    if (v !== 'true' && v !== 'false') throw bad(`Value for "${field}" must be true or false`);
    return v;
  }
  if (type === 'date') {
    if (!DATE_RE.test(v)) throw bad(`Value for "${field}" must be YYYY-MM-DD`);
    return v;
  }
  if (type === 'datetime') {
    if (DATE_RE.test(v)) return `${v}T00:00:00Z`;
    if (!DATETIME_RE.test(v)) throw bad(`Value for "${field}" must be an ISO date or datetime`);
    return v;
  }
  return soqlStr(v);
}

export const OPS: Record<string, string> = { equals: '=', notEqual: '!=', greaterThan: '>', lessThan: '<' };

export function buildSoql(
  input: LookupInput,
  allowed: { fields: string[] },
  readable: Set<string>,
  types: Record<string, string>,
  caps?: { filterable: Set<string>; sortable: Set<string> },
): { soql: string; dropped: string[]; select: string[]; limit: number } {
  if (!API_NAME.test(input.object)) throw bad('Invalid object');
  const allow = new Set(allowed.fields);
  const need = (f: string) => {
    if (typeof f !== 'string' || !allow.has(f) || !API_NAME.test(f)) throw bad(`Field "${String(f).slice(0, 80)}" is not available for lookup`);
    return f;
  };
  const needReadable = (f: string) => {
    need(f);
    if (!readable.has(f)) throw bad(`Field "${f}" is not available for lookup`);
    return f;
  };
  if (!Array.isArray(input.fields) || input.fields.length === 0) throw bad('fields must not be empty');
  const wanted = [...new Set(input.fields.map(need))];
  const select = wanted.filter((f) => readable.has(f));
  const dropped = wanted.filter((f) => !readable.has(f));
  if (select.length === 0) throw new AppError('NO_ACCESS', 'No readable fields');

  const where = (input.filters ?? []).map((flt) => {
    const f = needReadable(flt.field);
    if (caps && !caps.filterable.has(f)) throw bad(`Field "${f}" cannot be used as a filter`);
    const type = types[f] ?? 'string';
    if (flt.operator === 'in') {
      if (!Array.isArray(flt.value) || flt.value.length === 0 || flt.value.length > MAX_IN) throw bad(`"in" needs 1 to ${MAX_IN} values`);
      return `${f} IN (${flt.value.map((v) => literal(f, type, String(v))).join(', ')})`;
    }
    if (typeof flt.value !== 'string') throw bad(`Value for "${f}" must be a string`);
    if (flt.operator === 'contains') {
      if (NUMERIC.has(type) || type === 'boolean' || type === 'date' || type === 'datetime') throw bad(`"contains" is not valid for "${f}"`);
      return `${f} LIKE ${likeStr(flt.value)}`;
    }
    const op = OPS[flt.operator];
    if (!op) throw bad('Unknown operator');
    return `${f} ${op} ${literal(f, type, flt.value)}`;
  });

  let soql = `SELECT ${select.join(', ')} FROM ${input.object}`;
  if (where.length) soql += ` WHERE ${where.join(' AND ')}`;
  if (input.order_by) {
    const dir = input.order_by.direction;
    if (dir !== 'asc' && dir !== 'desc') throw bad('Invalid order direction');
    const of = needReadable(input.order_by.field);
    if (caps && !caps.sortable.has(of)) throw bad(`Field "${of}" cannot be used for sorting`);
    soql += ` ORDER BY ${of} ${dir.toUpperCase()}`;
  }
  const n = Number.isFinite(input.limit) ? Math.floor(input.limit as number) : DEFAULT_LIMIT;
  const limit = Math.max(1, Math.min(n, MAX_LIMIT));
  soql += ` LIMIT ${limit}`;
  return { soql, dropped, select, limit };
}

type Described = { label: string; queryable: boolean; fields: Map<string, { label: string; type: string }>; filterable: Set<string>; sortable: Set<string> };
const cache = new Map<string, { at: number; value: Described }>();
export function clearRecordCache(userId?: string): void {
  if (userId === undefined) cache.clear();
  else for (const k of [...cache.keys()]) if (k.startsWith(`${userId}\n`)) cache.delete(k);
}

async function describeObject(cfg: Config, ctx: UserCtx, object: string): Promise<Described> {
  const key = `${ctx.userId}\n${object}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const body = (await runSf(
    cfg, ctx, ['api', 'request', 'rest', `/services/data/${cfg.sfApiVersion}/sobjects/${object}/describe`], { raw: true },
  )) as { label?: unknown; queryable?: unknown; fields?: { name?: unknown; label?: unknown; type?: unknown; filterable?: unknown; sortable?: unknown }[] } | null;
  const fields = new Map<string, { label: string; type: string }>();
  const filterable = new Set<string>();
  const sortable = new Set<string>();
  for (const f of body?.fields ?? []) {
    if (typeof f.name === 'string' && f.filterable === true) filterable.add(f.name);
    if (typeof f.name === 'string' && f.sortable === true) sortable.add(f.name);
    if (typeof f.name === 'string') fields.set(f.name, { label: typeof f.label === 'string' ? f.label : f.name, type: typeof f.type === 'string' ? f.type : 'string' });
  }
  const value: Described = {
    label: typeof body?.label === 'string' ? body.label : object, queryable: body?.queryable === true, fields, filterable, sortable,
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function lookupRecords(cfg: Config, ctx: UserCtx, input: LookupInput): Promise<LookupResult> {
  if (!API_NAME.test(input.object)) throw bad('Invalid object');
  const catalog = await readCatalog(cfg);
  const entry = Object.hasOwn(catalog.records.objects, input.object) ? catalog.records.objects[input.object] : undefined;
  if (!entry) throw bad('Object is not available for lookup');
  const desc = await describeObject(cfg, ctx, input.object);
  if (!desc.queryable) throw new AppError('NO_ACCESS', 'No access to this object');
  const readable = new Set(desc.fields.keys());
  const types: Record<string, string> = {};
  for (const [name, f] of desc.fields) types[name] = f.type;
  const { soql, dropped, select, limit } = buildSoql(input, entry, readable, types, { filterable: desc.filterable, sortable: desc.sortable });
  const res = (await runSf(cfg, ctx, ['data', 'query', '-q', soql])) as { records?: Record<string, unknown>[]; totalSize?: number } | null;
  const recs = res?.records ?? [];
  const cell = (v: unknown): string | number | boolean | null =>
    v === null || v === undefined ? null : typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : JSON.stringify(v);
  return {
    object: input.object,
    objectLabel: desc.label,
    columns: select.map((f) => ({ field: f, label: desc.fields.get(f)?.label ?? f, type: types[f] ?? 'string' })),
    rows: recs.map((r) => select.map((f) => cell(r[f]))),
    droppedFields: dropped,
    limit,
    total: typeof res?.totalSize === 'number' ? res.totalSize : recs.length,
  };
}
