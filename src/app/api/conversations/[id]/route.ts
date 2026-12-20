import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { loadConfig } from '@/server/config';
import { log } from '@/server/log';
import { deleteChat, getChat, renameChat } from '@/server/history/store';
import { guardUser, json, originOk, readJson } from '../../admin/guard';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };
const Body = z.strictObject({ title: z.string().trim().min(1).max(80) });
const NOT_FOUND = () => json({ code: 'NOT_FOUND' }, 404);

export async function GET(req: NextRequest, { params }: Ctx) {
  const cfg = loadConfig();
  const g = await guardUser(cfg, req, false);
  if ('res' in g) return g.res;
  const chat = await getChat(cfg, g.tokens.userId, (await params).id);
  return chat ? json(chat) : NOT_FOUND();
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const cfg = loadConfig();
  const g = await guardUser(cfg, req, true);
  if ('res' in g) return g.res;
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return json({ code: 'BAD_REQUEST' }, 400);
  const { id } = await params;
  try {
    await renameChat(cfg, g.tokens.userId, id, parsed.data.title);
  } catch (e) {
    if (e instanceof Error && e.message === 'NOT_FOUND') return NOT_FOUND();
    log.info({ event: 'conversation_rename_failed' });
    return json({ code: 'INTERNAL' }, 500);
  }
  const chat = await getChat(cfg, g.tokens.userId, id);
  return chat ? json(chat.summary) : NOT_FOUND();
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const cfg = loadConfig();
  if (!originOk(cfg, req)) return json({ code: 'FORBIDDEN' }, 403); // no body, so no content-type requirement
  const g = await guardUser(cfg, req, false);
  if ('res' in g) return g.res;
  const { id } = await params;
  if (!(await getChat(cfg, g.tokens.userId, id))) return NOT_FOUND();
  await deleteChat(cfg, g.tokens.userId, id);
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}
