import { LlmSettings } from '@/components/settings/LlmSettings';
import { requireSuperadminPage } from '@/server/auth/adminPage';

export const dynamic = 'force-dynamic';

export default async function SettingsPage({ params }: { params: Promise<{ locale: string }> }) {
  await requireSuperadminPage((await params).locale);
  return <LlmSettings />;
}
