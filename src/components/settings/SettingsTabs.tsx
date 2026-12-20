'use client';

import { useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';

const TABS = [
  { href: '/settings', key: 'aiModel' },
  { href: '/settings/users', key: 'users' },
] as const;

export function SettingsTabs() {
  const t = useTranslations('settings.tabs');
  const pathname = usePathname();
  return (
    <nav className="s-tabs" aria-label={t('label')}>
      {TABS.map(({ href, key }) => (
        <Link key={href} href={href} className="g-btn s-tab" aria-current={pathname === href ? 'page' : undefined}>{t(key)}</Link>
      ))}
    </nav>
  );
}
