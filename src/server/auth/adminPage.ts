import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { loadConfig } from '@/server/config';
import { isSuperadmin } from '@/server/auth/admin';
import { readSessionCookie, SESSION_COOKIE } from '@/server/auth/session';
import { getTokens } from '@/server/auth/tokenStore';

/** For server pages and layouts: 404 unless the signed-in user is a superadmin. */
export async function requireSuperadminPage(locale: string): Promise<void> {
  setRequestLocale(locale);
  const cfg = loadConfig();
  const session = readSessionCookie(cfg, (await cookies()).get(SESSION_COOKIE)?.value);
  const tokens = session ? await getTokens(cfg, session.userId) : null;
  if (!tokens || !(await isSuperadmin(cfg, tokens))) notFound();
}
