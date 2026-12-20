import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { loadConfig } from '@/server/config';
import { log } from '@/server/log';
import { deleteSkill, ReportPatch, RecordObjects, SkillInput, setRecordObjects, toId15, updateReport, upsertSkill } from '@/server/catalog/store';
import { withRefresh } from '@/server/sf/cli';
import { listReportsForAdmin } from '@/server/sf/reports';
import { guard, json, readJson } from '../guard';
import { errorResponse } from './errors';
import { catalogView } from './view';

export const dynamic = 'force-dynamic';

const Body = z.union([
  z.object({ report: ReportPatch.extend({ id: z.string().min(1).max(300) }).strict() }).strict(),
  z.object({ skill: SkillInput.strict() }).strict(),
  z.object({ deleteSkill: z.string().regex(/^[a-z0-9-]{1,40}$/) }).strict(),
  z.object({ records: RecordObjects }).strict(),
]);
const hash = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 12);

export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, false);
  if ('res' in g) return g.res;
  try {
    return json(await catalogView(cfg, g.tokens));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, true);
  if ('res' in g) return g.res;
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return json({ code: 'BAD_REQUEST' }, 400);
  const body = parsed.data;
  const actor = g.tokens.userId;
  let event: string;
  try {
    if ('report' in body) {
      const { id, ...patch } = body.report;
      await updateReport(cfg, actor, id, patch);
      event = 'catalog_report';
    } else if ('skill' in body) {
      const { slug, ...skill } = body.skill;
      const known = new Set((await withRefresh(cfg, g.tokens, (ctx) => listReportsForAdmin(cfg, ctx))).map((r) => toId15(r.id)));
      if (skill.reportIds.some((id) => !known.has(toId15(id)))) return json({ code: 'UNKNOWN_REPORT' }, 400);
      await upsertSkill(cfg, actor, slug, skill);
      event = 'catalog_skill';
    } else if ('deleteSkill' in body) {
      await deleteSkill(cfg, actor, body.deleteSkill);
      event = 'catalog_skill_delete';
    } else {
      await setRecordObjects(cfg, actor, body.records);
      event = 'catalog_records';
    }
    log.info({ event, actorHash: hash(actor) });
    return json(await catalogView(cfg, g.tokens));
  } catch (e) {
    return errorResponse(e);
  }
}
