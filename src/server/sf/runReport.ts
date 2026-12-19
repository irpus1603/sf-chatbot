import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '@/server/config';
import {
  AppError, type DateRange, type ExtraFilter, type GroupedResult, type GroupedRow, type ReportInfo, type UserCtx,
} from '@/server/types';
import { runSf, userHome } from './cli';
import { describeReportRaw, resolveAllowedReport } from './reports';

const MAX_FILTERS = 5;
const MAX_VALUE_LEN = 200;
const FILTER_OPS = new Set(['equals', 'notEqual', 'contains', 'greaterThan', 'lessThan']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const LITERAL = /^[A-Z_]+$/;

const bad = (msg: string) => new AppError('INVALID_TOOL_INPUT', msg);

function validDate(s: unknown): s is string {
  if (typeof s !== 'string' || !ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function buildRunBody(
  describe: any, info: ReportInfo, range?: DateRange, filters: ExtraFilter[] = [],
): object {
  const md = describe.reportMetadata ?? {};
  let standardDateFilter = md.standardDateFilter;
  if (range) {
    if (!info.dateFilter) throw bad('This report has no date filter');
    if ('literal' in range) {
      if (typeof range.literal !== 'string' || !LITERAL.test(range.literal)) throw bad('Invalid date literal');
      standardDateFilter = { ...standardDateFilter, durationValue: range.literal, startDate: null, endDate: null };
    } else {
      if (!validDate(range.start) || !validDate(range.end) || range.start > range.end) throw bad('Invalid custom date range');
      standardDateFilter = { ...standardDateFilter, durationValue: 'CUSTOM', startDate: range.start, endDate: range.end };
    }
  }

  if (filters.length > MAX_FILTERS) throw bad('Too many filters');
  const allowed = new Set(info.filterableFields.map((f) => f.field));
  for (const f of filters) {
    if (!allowed.has(f.field)) throw bad('Filter field is not filterable');
    if (!FILTER_OPS.has(f.operator)) throw bad('Invalid filter operator');
    if (typeof f.value !== 'string' || f.value.length > MAX_VALUE_LEN) throw bad('Invalid filter value');
  }

  const existing: unknown[] = md.reportFilters ?? [];
  const reportFilters = [
    ...existing,
    ...filters.map((f) => ({ column: f.field, operator: f.operator, value: f.value })),
  ];
  let reportBooleanFilter = md.reportBooleanFilter;
  if (filters.length > 0 && typeof reportBooleanFilter === 'string' && reportBooleanFilter.trim() !== '') {
    const added = filters.map((_, i) => existing.length + i + 1).join(' AND ');
    reportBooleanFilter = `(${reportBooleanFilter}) AND ${added}`;
  }
  return { reportMetadata: { ...md, standardDateFilter, reportFilters, reportBooleanFilter } };
}

type Group = { key: string; label?: string; value?: unknown; groupings?: Group[] };
type Pt = { field: string; label: string; value: string };
type Node = { key: string; path: Pt[] };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function walk(gs: Group[] | undefined, parent: Pt[], fields: string[], leaves: Node[], inner: Node[]): void {
  for (const g of gs ?? []) {
    const text = String(g.label ?? g.value ?? '');
    const here = [...parent, { field: fields[parent.length] ?? '', label: text, value: text }];
    if (g.groupings && g.groupings.length > 0) {
      inner.push({ key: g.key, path: here });
      walk(g.groupings, here, fields, leaves, inner);
    } else {
      leaves.push({ key: g.key, path: here });
    }
  }
}

export function shapeFactMap(run: any, info: ReportInfo, fetchedAt: string): GroupedResult {
  const factMap = run?.factMap ?? {};
  const fieldsOf = (axis: 'down' | 'across') =>
    info.groupings.filter((g) => g.axis === axis).sort((a, b) => a.level - b.level).map((g) => g.field);
  const read = (k: string): Record<string, number | null> => {
    const aggs: { value?: unknown }[] = factMap[k]?.aggregates ?? [];
    return Object.fromEntries(info.aggregates.map((a, i) => [a.key, num(aggs[i]?.value)]));
  };

  const downLeaves: Node[] = [];
  const downInner: Node[] = [];
  walk(run?.groupingsDown?.groupings, [], fieldsOf('down'), downLeaves, downInner);

  const rows: GroupedRow[] = [];
  if (info.format === 'MATRIX') {
    const acrossLeaves: Node[] = [];
    walk(run?.groupingsAcross?.groupings, [], fieldsOf('across'), acrossLeaves, []);
    for (const d of downLeaves) {
      for (const a of acrossLeaves) {
        rows.push({ groups: [...d.path, ...a.path], values: read(`${d.key}!${a.key}`) });
      }
    }
    // Down-leaf totals (across summed) are subtotals too, so consumers never need to sum cells.
    downInner.push(...downLeaves);
  } else {
    for (const d of downLeaves) rows.push({ groups: d.path, values: read(`${d.key}!T`) });
  }
  if (rows.length === 0) throw new AppError('NO_DATA', 'The report returned no groups');

  return {
    reportId: info.id,
    reportName: info.name,
    url: info.url,
    fetchedAt,
    rows,
    subtotals: downInner.map((d) => ({ groups: d.path, values: read(`${d.key}!T`) })),
    grandTotal: read('T!T'),
    effective: { dateRange: '', filters: [] },
  };
}

function effectiveOf(describe: any, body: any): GroupedResult['effective'] {
  const ext = describe.reportExtendedMetadata ?? {};
  const label = (c: string): string => ext.detailColumnInfo?.[c]?.label ?? ext.groupingColumnInfo?.[c]?.label ?? c;
  const sdf = body.reportMetadata.standardDateFilter;
  const dateRange = !sdf ? '' : sdf.durationValue === 'CUSTOM' ? `${sdf.startDate}..${sdf.endDate}` : String(sdf.durationValue ?? '');
  const filters = (body.reportMetadata.reportFilters as { column: string; operator: string; value: unknown }[])
    .map((f) => `${label(f.column)} ${f.operator} ${String(f.value ?? '')}`.trim());
  return { dateRange, filters };
}

export async function runReport(
  cfg: Config, ctx: UserCtx, id: string, range?: DateRange, filters?: ExtraFilter[],
): Promise<GroupedResult> {
  const info = await resolveAllowedReport(cfg, ctx, id);
  if (!info) throw new AppError('NO_ACCESS', 'Report is not available');
  const describe = await describeReportRaw(cfg, ctx, info.id);
  const body = buildRunBody(describe, info, range, filters) as any;

  const home = await userHome(cfg, ctx.userId);
  const file = path.join(home, `run-${randomBytes(8).toString('hex')}.json`);
  await fs.writeFile(file, JSON.stringify(body), { mode: 0o600 });
  let run: unknown;
  try {
    run = await runSf(
      cfg, ctx,
      ['api', 'request', 'rest', `/services/data/${cfg.sfApiVersion}/analytics/reports/${info.id}?includeDetails=false`,
        '--method', 'POST', '--body', `@${file}`],
      { raw: true },
    );
  } finally {
    await fs.rm(file, { force: true });
  }
  const shaped = shapeFactMap(run, info, new Date().toISOString());
  return { ...shaped, effective: effectiveOf(describe, body) };
}
