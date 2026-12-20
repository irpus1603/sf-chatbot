'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Answer } from '@/server/answer/compose';
import { periodLabel } from '@/lib/format';

export function SourceFooter({ source }: { source: Answer['sources'][number] }) {
  const t = useTranslations('chat.source');
  const locale = useLocale() as 'en' | 'id';
  const when = new Date(source.fetchedAt);
  const time = Number.isNaN(when.getTime()) ? source.fetchedAt
    : new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(when);
  return (
    <footer className="c-source">
      <a href={source.url} target="_blank" rel="noopener noreferrer">{t('report')}: {source.reportName}</a>
      <span>{t('period')}: {periodLabel(source.period, locale)}</span>
      <span>{t('filters')}: {source.filters.length ? source.filters.join(', ') : t('none')}</span>
      <span>{t('fetched', { time })}</span>
    </footer>
  );
}
