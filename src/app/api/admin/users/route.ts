import type { NextRequest } from 'next/server';
import { loadConfig } from '@/server/config';
import { guard, json } from '../guard';
import { usersView } from './view';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, false);
  if ('res' in g) return g.res;
  return json(await usersView(cfg));
}
