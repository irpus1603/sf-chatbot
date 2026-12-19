import type { Config } from '@/server/config';
import { AppError, type ReportFormat, type ReportInfo, type UserCtx } from '@/server/types';
import { runSf } from './cli';

const TTL_MS = 300_000;
const CONCURRENCY = 4;

type Entry<T> = { at: number; value: T };
type UserCache = { list?: Entry<ReportInfo[]>; raw: Map<string, Entry<any>> };
const cache = new Map<string, UserCache>();

export function clearReportCache(userId?: string): void {
  if (userId === undefined) cache.clear();
  else cache.delete(userId);
}

function userCache(userId: string): UserCache {
  let c = cache.get(userId);
  if (!c) { c = { raw: new Map() }; cache.set(userId, c); }
  return c;
}

const fresh = <T>(e: Entry<T> | undefined): e is Entry<T> => !!e && Date.now() - e.at < TTL_MS;

const soqlString = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;

export const isReportId = (id: string): boolean => /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(id);

function assertReportId(id: string): void {
  if (!isReportId(id)) throw new AppError('INVALID_TOOL_INPUT', 'Invalid report id');
}

export async function describeReportRaw(cfg: Config, ctx: UserCtx, id: string): Promise<any> {
  assertReportId(id);
  const uc = userCache(ctx.userId);
  const hit = uc.raw.get(id);
  if (fresh(hit)) return hit.value;
  const value = await runSf(
    cfg, ctx,
    ['api', 'request', 'rest', `/services/data/${cfg.sfApiVersion}/analytics/reports/${id}/describe`],
    { raw: true },
  );
  uc.raw.set(id, { at: Date.now(), value });
  return value;
}

type ColInfo = Record<string, { label?: string; dataType?: string } | undefined>;

/** `folder` is not part of the describe payload; listReports passes it from the SOQL row. */
export async function describeReport(cfg: Config, ctx: UserCtx, id: string, folder = ''): Promise<ReportInfo> {
  assertReportId(id);
  const raw = await describeReportRaw(cfg, ctx, id);
  const md = raw.reportMetadata ?? {};
  const ext = raw.reportExtendedMetadata ?? {};
  const detailInfo: ColInfo = ext.detailColumnInfo ?? {};
  const groupInfo: ColInfo = ext.groupingColumnInfo ?? {};
  const aggInfo: ColInfo = ext.aggregateColumnInfo ?? {};
  const format = md.reportFormat as ReportFormat;

  const groupings: ReportInfo['groupings'] = [
    ...(md.groupingsDown ?? []).map((g: { name: string }, level: number) => ({ g, level, axis: 'down' as const })),
    ...(md.groupingsAcross ?? []).map((g: { name: string }, level: number) => ({ g, level, axis: 'across' as const })),
  ].map(({ g, level, axis }) => ({ field: g.name, label: groupInfo[g.name]?.label ?? g.name, level, axis }));

  const aggregates: ReportInfo['aggregates'] = (md.aggregates ?? []).map((key: string) => ({
    key,
    label: aggInfo[key]?.label ?? key,
    dataType: key === 'RowCount' ? 'int' : (aggInfo[key]?.dataType ?? 'double'),
    uniqueCount: key.startsWith('u!'),
  }));

  const sdf = md.standardDateFilter;
  const dateFilter: ReportInfo['dateFilter'] = sdf?.column
    ? {
        column: sdf.column,
        label: detailInfo[sdf.column]?.label ?? sdf.column,
        defaultLiteral: !sdf.durationValue || sdf.durationValue === 'CUSTOM' ? null : sdf.durationValue,
      }
    : null;

  const seen = new Set<string>();
  const filterableFields: ReportInfo['filterableFields'] = [];
  for (const [field, info] of [
    ...(md.detailColumns ?? []).map((c: string) => [c, detailInfo[c]] as const),
    ...groupings.map((g) => [g.field, groupInfo[g.field]] as const),
  ]) {
    if (seen.has(field)) continue;
    seen.add(field);
    filterableFields.push({ field, label: info?.label ?? field, dataType: info?.dataType ?? 'string' });
  }

  return {
    id: md.id ?? id,
    name: md.name ?? '',
    description: md.description ?? '',
    folder,
    format,
    supported: format === 'SUMMARY' || format === 'MATRIX',
    groupings,
    aggregates,
    dateFilter,
    filterableFields,
    url: `${ctx.instanceUrl}/lightning/r/Report/${id}/view`,
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

type Row = { Id: string; Name: string; Description: string | null; FolderName: string };

export async function listReports(cfg: Config, ctx: UserCtx): Promise<ReportInfo[]> {
  const uc = userCache(ctx.userId);
  if (fresh(uc.list)) return uc.list.value;
  const soql =
    'SELECT Id, Name, Description, FolderName, Format FROM Report WHERE FolderName IN (' +
    cfg.chatbotFolders.map(soqlString).join(', ') + ') ORDER BY Name';
  const res = (await runSf(cfg, ctx, ['data', 'query', '-q', soql])) as { records?: Row[] };
  const described = await mapLimit(res.records ?? [], CONCURRENCY, async (r) => {
    try {
      const info = await describeReport(cfg, ctx, r.Id, r.FolderName);
      return { ...info, name: info.name || r.Name, description: info.description || r.Description || '' };
    } catch (e) {
      if (e instanceof AppError && e.code === 'NO_ACCESS') return null;
      throw e;
    }
  });
  const value = described.filter((r): r is ReportInfo => r !== null);
  uc.list = { at: Date.now(), value };
  return value;
}

export async function resolveAllowedReport(cfg: Config, ctx: UserCtx, id: string): Promise<ReportInfo | null> {
  if (!isReportId(id)) return null;
  const key = id.slice(0, 15);
  return (await listReports(cfg, ctx)).find((r) => r.id.slice(0, 15) === key) ?? null;
}

export async function isAllowedReport(cfg: Config, ctx: UserCtx, id: string): Promise<boolean> {
  return (await resolveAllowedReport(cfg, ctx, id)) !== null;
}
