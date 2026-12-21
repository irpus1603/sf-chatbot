import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { loadConfig } from '@/server/config';
import { PROVIDER_IDS, VERTEX_REGION_RE } from '@/lib/providers';
import { log } from '@/server/log';
import { readSettingsView, updateProvider } from '@/server/llm/settings';
import { guard, json, readJson } from '../guard';

export const dynamic = 'force-dynamic';

const httpUrl = z.string().max(500).refine((v) => {
  try { const p = new URL(v).protocol; return p === 'http:' || p === 'https:'; } catch { return false; }
});
const Body = z.object({
  provider: z.enum(PROVIDER_IDS),
  // A model name, never a web address (a base URL pasted here makes every request fail).
  model: z.string().regex(/^[^\u0000-\u001f]{1,200}$/).refine((v) => !v.includes('://')).optional(),
  baseUrl: httpUrl.nullable().optional(),
  // The service-account JSON is long; every other key stays at 500.
  apiKey: z.string().trim().min(8).max(10000).optional(),
  region: z.string().regex(VERTEX_REGION_RE).optional(),
  clearKey: z.boolean().optional(),
  makeActive: z.boolean().optional(),
}).strict().refine((b) => b.baseUrl === undefined || b.provider === 'custom')
  .refine((b) => b.region === undefined || b.provider === 'vertex')
  .refine((b) => b.apiKey === undefined || b.provider === 'vertex' || b.apiKey.length <= 500);

export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, false);
  if ('res' in g) return g.res;
  return json(await readSettingsView(cfg));
}

export async function PUT(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, true);
  if ('res' in g) return g.res;
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return json({ code: 'BAD_REQUEST' }, 400);
  const input = parsed.data;
  try {
    const { changed } = await updateProvider(cfg, g.tokens.userId, input);
    const view = await readSettingsView(cfg);
    log.info({ event: 'llm_settings', userId: g.tokens.userId, provider: input.provider, model: view.providers[input.provider].model, changed });
    return json(view);
  } catch (e) {
    if (e instanceof Error && e.message === 'INCOMPLETE') return json({ code: 'INCOMPLETE' }, 400);
    if (e instanceof Error && e.message.startsWith('SA_INVALID:')) return json({ code: 'SA_INVALID', field: e.message.slice('SA_INVALID:'.length) }, 400);
    return json({ code: 'INTERNAL' }, 500);
  }
}
