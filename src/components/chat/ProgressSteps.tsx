'use client';

import { useTranslations } from 'next-intl';
import type { ChatEvent } from '@/server/orchestrator';
import { periodLabel } from '@/lib/format';

export type StepEvent = Extract<ChatEvent, { type: 'step' }>;

/* state: busy while the stream is open, done after an answer, failed after an error.
   source: the answer's report and effective period (the last run), shown once done. */
export function ProgressSteps({ steps, state, locale, source }: {
  steps: StepEvent[]; state: 'busy' | 'done' | 'failed'; locale: 'en' | 'id';
  source?: { reportName: string; period: string };
}) {
  const t = useTranslations('chat.steps');
  const running = steps.findLast((s) => s.step === 'running');
  if (steps.length === 0) return null;
  const report = (state === 'done' ? source?.reportName : undefined) ?? running?.reportName ?? '';
  const period = periodLabel(source?.period ?? '', locale);
  const done = (text: React.ReactNode) => <li className="c-step is-done"><span aria-hidden="true">✓</span> {text}</li>;
  const busy = (text: React.ReactNode) => <li className="c-step"><span className="c-spin" aria-hidden="true" /> {text}</li>;
  return (
    <ul className="c-steps" role="status" aria-live="polite">
      {running ? done(t('found')) : state === 'busy' ? busy(t('finding')) : null}
      {running && state === 'busy' && busy(t('running', { report }))}
      {running && state === 'done' && done(t.rich('ran', { report, period, b: (c) => <b>{c}</b> }))}
    </ul>
  );
}
