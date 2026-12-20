import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { LlmSettings } from '@/components/settings/LlmSettings';
import { loadConfig } from '@/server/config';
import { isAdmin } from '@/server/auth/admin';
import { readSessionCookie, SESSION_COOKIE } from '@/server/auth/session';
import { getTokens } from '@/server/auth/tokenStore';

export const dynamic = 'force-dynamic';

export default async function SettingsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const cfg = loadConfig();
  const session = readSessionCookie(cfg, (await cookies()).get(SESSION_COOKIE)?.value);
  const tokens = session ? await getTokens(cfg, session.userId) : null;
  if (!tokens || !isAdmin(cfg, tokens)) notFound();
  return <LlmSettings />;
}
