'use client';

import { useLocale, useTranslations } from 'next-intl';
import { usePathname, useRouter } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';

export function LocaleSwitch() {
  const t = useTranslations('topbar');
  const locale = useLocale();
  const pathname = usePathname();
  const router = useRouter();
  return (
    <div className="g-pill" role="group" aria-label={t('language')}>
      {routing.locales.map((l) => (
        <button key={l} type="button" aria-pressed={l === locale} lang={l}
          onClick={() => { if (l !== locale) router.replace(pathname, { locale: l }); }}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
