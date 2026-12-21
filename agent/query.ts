// Path-aware, read-only SOQL builder for the Salesforce agent. Structured input only.
import { isBlockedField, isBlockedObject, USER_FIELDS, type FieldMeta } from './policy';
import { AppError } from '../src/server/types';
import { API_NAME, NUMERIC, OPS, likeStr, literal, type LookupOp } from '../src/server/sf/records';

export type Describe = { name: string; label: string; queryable: boolean; fields: Map<string, FieldMeta> };
export type QueryInput = {
  object: string;
  fields: string[];
  filters?: { field: string; operator: LookupOp; value: string | string[] }[];
  order_by?: { field: string; direction: 'asc' | 'desc' };
  limit?: number;
};
export type QueryResult = { soql: string; columns: { field: string; label: string; type: string }[]; limit: number };

const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 10;
const MAX_IN = 20;
const MAX_SEGMENTS = 3;

const bad = (msg: string) => new AppError('INVALID_TOOL_INPUT', msg);
const na = (p: unknown) => bad(`Field "${String(p).slice(0, 80)}" is not available for lookup`);

type Resolved = { path: string; meta: FieldMeta };

export async function buildAgentQuery(
  input: QueryInput,
  describe: (obj: string) => Promise<Describe>,
  extra: Set<string>,
): Promise<QueryResult> {
  if (typeof input.object !== 'string' || !API_NAME.test(input.object) || isBlockedObject(input.object)) throw bad('Object is not available for lookup');
  const root = await describe(input.object);
  if (!root.queryable) throw bad('No access to this object');
  if (!Array.isArray(input.fields) || input.fields.length === 0) throw bad('fields must not be empty');

  const cache = new Map<string, Describe>([[input.object, root]]);
  const get = async (o: string) => {
    let d = cache.get(o);
    if (!d) cache.set(o, (d = await describe(o)));
    return d;
  };

  // One check for hop and final fields: User exposes only USER_FIELDS (none are references, so no hop leaves User).
  const fieldAllowed = (obj: string, m: FieldMeta) =>
    !(obj.toLowerCase() === 'user' && !USER_FIELDS.has(m.name)) && !isBlockedField(obj, m, extra);

  const resolve = async (token: unknown): Promise<Resolved> => {
    if (typeof token !== 'string') throw na(token);
    const segs = token.split('.');
    if (segs.length > MAX_SEGMENTS) throw bad(`Field path "${token.slice(0, 80)}" is too deep (at most 2 relationships)`);
    if (!segs.every((s) => API_NAME.test(s))) throw na(token);
    let desc = root;
    for (let i = 0; i < segs.length - 1; i++) {
      const rel = segs[i].toLowerCase();
      const hop = [...desc.fields.values()].find((m) => m.relationshipName?.toLowerCase() === rel);
      if (!hop) throw bad(`Unknown relationship "${segs[i]}" in "${token.slice(0, 80)}"`);
      if (hop.polymorphic || hop.referenceTo.length !== 1) throw na(token);
      if (!fieldAllowed(desc.name, hop)) throw na(token);
      const target = hop.referenceTo[0];
      if (isBlockedObject(target)) throw na(token);
      desc = await get(target);
    }
    const last = segs[segs.length - 1];
    const meta = desc.fields.get(last) ?? [...desc.fields.values()].find((m) => m.name.toLowerCase() === last.toLowerCase());
    if (!meta) throw bad(`Unknown field "${last}" in "${token.slice(0, 80)}"`);
    if (!fieldAllowed(desc.name, meta)) throw na(token);
    return { path: [...segs.slice(0, -1), meta.name].join('.'), meta };
  };

  const select: Resolved[] = [];
  for (const t of input.fields) {
    const r = await resolve(t);
    if (!select.some((s) => s.path === r.path)) select.push(r);
  }

  const where: string[] = [];
  for (const flt of input.filters ?? []) {
    const { path, meta } = await resolve(flt.field);
    if (!meta.filterable) throw bad(`Field "${path}" cannot be used as a filter`);
    const type = meta.type;
    if (flt.operator === 'in') {
      if (!Array.isArray(flt.value) || flt.value.length === 0 || flt.value.length > MAX_IN) throw bad(`"in" needs 1 to ${MAX_IN} values`);
      where.push(`${path} IN (${flt.value.map((v) => literal(path, type, String(v))).join(', ')})`);
      continue;
    }
    if (typeof flt.value !== 'string') throw bad(`Value for "${path}" must be a string`);
    if (flt.operator === 'contains') {
      if (NUMERIC.has(type) || type === 'boolean' || type === 'date' || type === 'datetime') throw bad(`"contains" is not valid for "${path}"`);
      where.push(`${path} LIKE ${likeStr(flt.value)}`);
      continue;
    }
    const op = OPS[flt.operator];
    if (!op) throw bad('Unknown operator');
    where.push(`${path} ${op} ${literal(path, type, flt.value)}`);
  }

  let soql = `SELECT ${select.map((s) => s.path).join(', ')} FROM ${root.name}`;
  if (where.length) soql += ` WHERE ${where.join(' AND ')}`;
  if (input.order_by) {
    const dir = input.order_by.direction;
    if (dir !== 'asc' && dir !== 'desc') throw bad('Invalid order direction');
    const o = await resolve(input.order_by.field);
    if (!o.meta.sortable) throw bad(`Field "${o.path}" cannot be used for sorting`);
    soql += ` ORDER BY ${o.path} ${dir.toUpperCase()}`;
  }
  const n = Number.isFinite(input.limit) ? Math.floor(input.limit as number) : DEFAULT_LIMIT;
  const limit = Math.max(1, Math.min(n, MAX_LIMIT));
  soql += ` LIMIT ${limit}`;
  return { soql, columns: select.map((s) => ({ field: s.path, label: s.meta.label, type: s.meta.type })), limit };
}
