import { SkillsSettings } from '@/components/settings/SkillsSettings';
import { AgentSettings } from '@/components/settings/AgentSettings';
import { requireSuperadminPage } from '@/server/auth/adminPage';

export const dynamic = 'force-dynamic';

export default async function SkillsPage({ params }: { params: Promise<{ locale: string }> }) {
  await requireSuperadminPage((await params).locale);
  return (
    <SkillsSettings>
      <AgentSettings />
    </SkillsSettings>
  );
}
