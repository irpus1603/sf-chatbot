import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { loadConfig } from '@/server/config';
import { PROVIDER_IDS } from '@/lib/providers';
import { getSavedSelection } from '@/server/llm/settings';
import { testProvider } from '@/server/llm/testProvider';
import { guard, json, readJson } from '../../guard';

export const dynamic = 'force-dynamic';

const Body = z.object({ provider: z.enum(PROVIDER_IDS) }).strict();

export async function POST(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, true);
  if ('res' in g) return g.res;
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return json({ code: 'BAD_REQUEST' }, 400);
  const sel = await getSavedSelection(cfg, parsed.data.provider);
  if (!sel) return json({ ok: false, reason: 'not_saved' });
  return json(await testProvider(sel));
}
