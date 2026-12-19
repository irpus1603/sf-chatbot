import { NextResponse, type NextRequest } from 'next/server';
import { loadConfig } from '@/server/config';
import { SESSION_COOKIE } from '@/server/auth/session';
import { getUserCtx } from '@/server/auth/userContext';
import { getTokens } from '@/server/auth/tokenStore';
import { withRefresh } from '@/server/sf/cli';
import { listReports } from '@/server/sf/reports';
import { AppError } from '@/server/types';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const cfg = loadConfig();
  try {
    const { ctx } = await getUserCtx(cfg, req.cookies.get(SESSION_COOKIE)?.value);
    const tokens = await getTokens(cfg, ctx.userId);
    if (!tokens) throw new AppError('SESSION_EXPIRED', 'No stored tokens');
    const all = await withRefresh(cfg, tokens, (c) => listReports(cfg, c));
    const reports = all.filter((r) => r.supported).map(({ id, name, description }) => ({ id, name, description }));
    return NextResponse.json({ reports }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    if (e instanceof AppError && e.code === 'SESSION_EXPIRED') return NextResponse.json({ code: e.code }, { status: 401 });
    return NextResponse.json({ code: e instanceof AppError ? e.code : 'SF_UNAVAILABLE' }, { status: 502 });
  }
}
