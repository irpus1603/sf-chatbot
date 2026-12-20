import { UsersSettings } from '@/components/settings/UsersSettings';
import { requireSuperadminPage } from '@/server/auth/adminPage';

export const dynamic = 'force-dynamic';

export default async function UsersPage({ params }: { params: Promise<{ locale: string }> }) {
  await requireSuperadminPage((await params).locale);
  return <UsersSettings />;
}
