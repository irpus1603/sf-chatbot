import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { loadConfig } from '@/server/config';
import { log } from '@/server/log';
import { setRole } from '@/server/auth/users';
import { guard, json, readJson } from '../../guard';
import { usersView } from '../view';

export const dynamic = 'force-dynamic';

const Body = z.object({ role: z.enum(['superadmin', 'technical', 'user']) }).strict();
const hash = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 12);

export async function PUT(req: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, true);
  if ('res' in g) return g.res;
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return json({ code: 'BAD_REQUEST' }, 400);
  const { userId } = await params;
  try {
    await setRole(cfg, g.tokens.userId, userId, parsed.data.role);
  } catch (e) {
    const code = e instanceof Error ? e.message : '';
    if (code === 'NOT_FOUND') return json({ code }, 404);
    if (code === 'LOCKED' || code === 'LAST_SUPERADMIN') return json({ code }, 400);
    log.info({ event: 'user_role_failed' });
    return json({ code: 'INTERNAL' }, 500);
  }
  log.info({ event: 'user_role', actorHash: hash(g.tokens.userId), targetHash: hash(userId), role: parsed.data.role });
  return json(await usersView(cfg));
}
