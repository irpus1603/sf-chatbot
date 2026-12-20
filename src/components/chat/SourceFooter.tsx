'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Answer } from '@/server/answer/compose';
import { periodLabel } from '@/lib/format';

/* One line group per Report run; the same Report may appear twice with different periods. */
export function SourceFooter({ sources }: { sources: Answer['sources'] }) {
  const t = useTranslations('chat.source');
  const locale = useLocale() as 'en' | 'id';
  const fmt = new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <footer className="c-sources">
      {sources.map((source, i) => {
        const when = new Date(source.fetchedAt);
        const time = Number.isNaN(when.getTime()) ? source.fetchedAt : fmt.format(when);
        return (
          <div className="c-source" key={i}>
            <a href={source.url} target="_blank" rel="noopener noreferrer">{t('report')}: {source.reportName}</a>
            <span>{t('period')}: {periodLabel(source.period, locale)}</span>
            <span>{t('filters')}: {source.filters.length ? source.filters.join(', ') : t('none')}</span>
            <span>{t('fetched', { time })}</span>
          </div>
        );
      })}
    </footer>
  );
}
