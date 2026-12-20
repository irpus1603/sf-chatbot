import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { AppShell } from '@/components/shell/AppShell';
import { loadConfig } from '@/server/config';
import { readSessionCookie, SESSION_COOKIE } from '@/server/auth/session';
import { isSuperadmin } from '@/server/auth/admin';
import { getTokens } from '@/server/auth/tokenStore';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const cfg = loadConfig();
  const session = readSessionCookie(cfg, (await cookies()).get(SESSION_COOKIE)?.value);
  const tokens = session ? await getTokens(cfg, session.userId) : null;
  if (!tokens) redirect(`/${locale}/login`);
  return <AppShell displayName={tokens.displayName} isAdmin={await isSuperadmin(cfg, tokens)}>{children}</AppShell>;
}
