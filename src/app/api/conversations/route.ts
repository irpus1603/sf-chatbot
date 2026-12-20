import type { NextRequest } from 'next/server';
import { loadConfig } from '@/server/config';
import { listChats } from '@/server/history/store';
import { guardUser, json } from '../admin/guard';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guardUser(cfg, req, false);
  if ('res' in g) return g.res;
  return json({ chats: await listChats(cfg, g.tokens.userId) });
}
