'use client';

import { useId } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { Journey } from '@/server/answer/compose';
import { toDisplay, type DisplayItem } from './journeyModel';
import './journey.css';

// Same locale mapping as ChatScreen, so "en" dates read "2 Dec".
const intlLocale = (l: string) => (l === 'id' ? 'id-ID' : 'en-GB');

// More steps than this cannot fit a row without breaking names: show them as a column at every width.
const ROW_MAX_STEPS = 5;

function formatDay(iso: string | null, fmt: Intl.DateTimeFormat): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : fmt.format(d);
}

/** One record's approval as a journey: earlier attempts, then the steps of the latest run. */
export function JourneyView({ journey }: { journey: Journey }) {
  const t = useTranslations('chat.journey');
  const locale = useLocale();
  const titleId = useId();
  const fmt = new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'short' });
  const list = new Intl.ListFormat(intlLocale(locale), { type: 'conjunction' });
  const { items, earlier } = toDisplay(journey);

  const status = (k: DisplayItem['statusKey']) => t(`status.${k}`);
  const waitingText = (it: DisplayItem) =>
    it.waitingDays === null ? null : it.waitingDays < 1 ? t('waitingToday') : t('waitingDays', { count: it.waitingDays });
  // "2 approvers: A and B"; a single actor is shown by name only.
  const actorsText = (a: string[]) =>
    a.length === 0 ? null : a.length === 1 ? a[0] : `${t('approvers', { count: a.length })}: ${list.format(a)}`;
  const many = items.length > ROW_MAX_STEPS;

  return (
    <section className={`c-journey${many ? ' c-journey--many' : ''}`} aria-labelledby={titleId}>
      <p className="c-card__caption" id={titleId}>{journey.process.trim() ? `${t('title')} · ${journey.process}` : t('title')}</p>

      {earlier.map((e, i) => {
        const day = formatDay(e.dateIso, fmt);
        const args = {
          status: status(e.statusKey).toLocaleLowerCase(intlLocale(locale)),
          hasStep: e.endedStep ? 'yes' : 'no',
          step: e.endedStep ?? '',
        };
        // No number when the agent could not read the full history: a guessed number could be wrong.
        const line = e.attempt === null ? t('attemptEarlier', args) : t('attempt', { ...args, n: e.attempt });
        return <p key={i} className="c-journey__earlier">{day ? `${line} · ${day}` : line}</p>;
      })}

      <ol className="c-journey__steps" aria-label={t('title')}>
        {items.map((it) => {
          const day = formatDay(it.dateIso, fmt);
          const wait = waitingText(it);
          const who = actorsText(it.actors);
          const dashed = it.statusKey === 'skipped' || it.statusKey === 'not_reached';
          return (
            <li key={it.key} className={`c-journey__step c-journey__step--${it.tone}${dashed ? ' c-journey__step--dashed' : ''}`}>
              <span className="c-journey__icon" aria-hidden="true">{it.icon}</span>
              <span className="c-journey__body">
                <span className="c-journey__name">{it.name}</span>
                <span className="c-journey__status">{status(it.statusKey)}</span>
                {who && <span className="c-journey__meta">{who}</span>}
                {day && it.dateIso && <time className="c-journey__meta" dateTime={it.dateIso}>{day}</time>}
                {wait && <span className="c-journey__meta c-journey__wait">{wait}</span>}
                {it.conditional && it.statusKey === 'not_reached' && <span className="c-journey__meta">{t('maySkip')}</span>}
              </span>
            </li>
          );
        })}
      </ol>

      {!journey.plannedKnown && <p className="c-card__note">{t('plannedUnknown')}</p>}
    </section>
  );
}
