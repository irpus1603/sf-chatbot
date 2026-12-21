import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { loadConfig } from '@/server/config';
import { agentSettingsCall, type AgentSettingsReply } from '@/server/agentClient';
import { guard, json, readJson } from '../guard';

export const dynamic = 'force-dynamic';

// Only the settings object is taken from the body; the agent validates its contents.
const Body = z.object({ settings: z.object({}).passthrough() }).strict();

const reply = (r: AgentSettingsReply) => {
  if (r.ok) return json(r.settings);
  if (r.status === 400) return json({ code: r.code, message: r.message }, 400);
  return json({ code: r.code }, r.status);
};

export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, false);
  if ('res' in g) return g.res;
  return reply(await agentSettingsCall(cfg, 'GET'));
}

export async function PUT(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, true);
  if ('res' in g) return g.res;
  const parsed = Body.safeParse(await readJson(req));
  if (!parsed.success) return json({ code: 'BAD_REQUEST' }, 400);
  return reply(await agentSettingsCall(cfg, 'PUT', { actorUserId: g.tokens.userId, settings: parsed.data.settings }));
}
