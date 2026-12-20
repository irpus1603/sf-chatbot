import { ReportsSettings } from '@/components/settings/ReportsSettings';
import { requireSuperadminPage } from '@/server/auth/adminPage';

export const dynamic = 'force-dynamic';

export default async function ReportsPage({ params }: { params: Promise<{ locale: string }> }) {
  await requireSuperadminPage((await params).locale);
  return <ReportsSettings />;
}
