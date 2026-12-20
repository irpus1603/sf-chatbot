import type { NextRequest } from 'next/server';
import { loadConfig } from '@/server/config';
import { runSf, withRefresh } from '@/server/sf/cli';
import { guard, json } from '../../guard';
import { errorResponse } from '../errors';

export const dynamic = 'force-dynamic';

const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
type Obj = { name?: unknown; label?: unknown; queryable?: unknown };
type Fld = { name?: unknown; label?: unknown; type?: unknown };
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Metadata only (object and field names, labels, types), through the admin's own login. */
export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  const g = await guard(cfg, req, false);
  if ('res' in g) return g.res;
  const name = req.nextUrl.searchParams.get('name');
  if (name !== null && !API_NAME.test(name)) return json({ code: 'BAD_REQUEST' }, 400);
  const base = `/services/data/${cfg.sfApiVersion}/sobjects`;
  try {
    const body = (await withRefresh(cfg, g.tokens, (ctx) =>
      runSf(cfg, ctx, ['api', 'request', 'rest', name ? `${base}/${name}/describe` : base], { raw: true }))) as
      { sobjects?: Obj[]; fields?: Fld[] } | null;
    if (name) {
      const fields = (body?.fields ?? []).map((f) => ({ name: str(f.name), label: str(f.label), type: str(f.type) }));
      return json({ fields });
    }
    const objects = (body?.sobjects ?? []).filter((o) => o.queryable === true)
      .map((o) => ({ name: str(o.name), label: str(o.label) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return json({ objects });
  } catch (e) {
    return errorResponse(e);
  }
}
