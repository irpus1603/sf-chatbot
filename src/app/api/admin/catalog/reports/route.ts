import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { loadConfig } from '@/server/config';
import { log } from '@/server/log';
import { addReport, removeReport, toId15 } from '@/server/catalog/store';
import { withRefresh } from '@/server/sf/cli';
import { clearReportCache, describeReport } from '@/server/sf/reports';
import { AppError } from '@/server/types';
import { guard, json, readJson } from '../../guard';
import { errorResponse } from '../errors';
import { catalogView } from '../view';

export const dynamic = 'force-dynamic';

const Body = z.object({ link: z.string().min(1).max(500) }).strict();
const hash = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 12);

export async function POST(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, true);
  if ('res' in g) return g.res;
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return json({ code: 'BAD_REQUEST' }, 400);
  const id = toId15(parsed.data.link);
  if (!id) return json({ code: 'BAD_LINK' }, 400);
  try {
    try {
      await withRefresh(cfg, g.tokens, (ctx) => describeReport(cfg, ctx, id));
    } catch (e) {
      if (e instanceof AppError && e.code === 'NO_ACCESS') return json({ code: 'NOT_FOUND' }, 404);
      throw e;
    }
    await addReport(cfg, g.tokens.userId, id);
    log.info({ event: 'catalog_report_add', actorHash: hash(g.tokens.userId) });
    return json(await catalogView(cfg, g.tokens));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, false);
  if ('res' in g) return g.res;
  const origin = req.headers.get('origin');
  if (origin !== null && origin !== new URL(cfg.sfCallbackUrl).origin) return json({ code: 'FORBIDDEN' }, 403);
  const id = req.nextUrl.searchParams.get('id');
  if (!id || !toId15(id)) return json({ code: 'BAD_REQUEST' }, 400);
  try {
    await removeReport(cfg, g.tokens.userId, id);
    clearReportCache(g.tokens.userId);
    log.info({ event: 'catalog_report_remove', actorHash: hash(g.tokens.userId) });
    return json(await catalogView(cfg, g.tokens));
  } catch (e) {
    return errorResponse(e);
  }
}
