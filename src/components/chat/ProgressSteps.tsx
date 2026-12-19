'use client';

import { useTranslations } from 'next-intl';
import type { ChatEvent } from '@/server/orchestrator';
import { periodLabel } from '@/lib/format';

export type StepEvent = Extract<ChatEvent, { type: 'step' }>;

/* state: busy while the stream is open, done after an answer, failed after an error. */
export function ProgressSteps({ steps, state, locale }: { steps: StepEvent[]; state: 'busy' | 'done' | 'failed'; locale: 'en' | 'id' }) {
  const t = useTranslations('chat.steps');
  const running = steps.find((s) => s.step === 'running');
  if (steps.length === 0) return null;
  const report = running?.reportName ?? '';
  const period = periodLabel(running?.period ?? '', locale);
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
