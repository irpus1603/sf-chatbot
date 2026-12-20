import { SettingsTabs } from '@/components/settings/SettingsTabs';
import { requireSuperadminPage } from '@/server/auth/adminPage';

export const dynamic = 'force-dynamic';

export default async function SettingsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  await requireSuperadminPage(locale);
  return (
    <div className="s-settings">
      <SettingsTabs />
      {children}
    </div>
  );
}
