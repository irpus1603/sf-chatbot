'use client';

import { useTranslations } from 'next-intl';
import type { ChatEvent } from '@/server/orchestrator';
import { periodLabel } from '@/lib/format';

export type StepEvent = Extract<ChatEvent, { type: 'step' }>;

// "Custom_Thing__c" -> "Custom Thing"
const pretty = (api: string) => api.replace(/__c$/, '').replace(/_+/g, ' ').trim() || api;

/* state: busy while the stream is open, done after an answer, failed after an error.
   sources: the answer's Reports and effective periods, one per run in order, shown once done.
   'thinking' steps are heartbeats: they add no line. An 'agent' step (a Salesforce records question)
   adds its own line and, alone, no report-finding line. */
export function ProgressSteps({ steps, state, locale, sources }: {
  steps: StepEvent[]; state: 'busy' | 'done' | 'failed'; locale: 'en' | 'id';
  sources?: { reportName: string; period: string }[];
}) {
  const t = useTranslations('chat.steps');
  const tp = useTranslations('chat.progress');
  const reportish = steps.some((s) => s.step === 'finding' || s.step === 'running' || s.step === 'lookup');
  const finding = reportish || steps.some((s) => s.step === 'agent');
  // Before the AI looks at the Reports it is just thinking; a reply-only turn never shows "Finding".
  if (!finding) {
    return state === 'busy'
      ? <ul className="c-steps" role="status" aria-live="polite"><li className="c-step"><span className="c-spin" aria-hidden="true" /> {t('thinking')}</li></ul>
      : null;
  }
  const work = steps.filter((s) => s.step === 'running' || s.step === 'lookup' || s.step === 'agent');
  const runCount = work.filter((s) => s.step === 'running').length;
  // Periods are only known when every run produced a source; otherwise show the step's own name.
  const matched = state === 'done' && sources && sources.length === runCount ? sources : undefined;
  const done = (key: string, text: React.ReactNode) => <li key={key} className="c-step is-done"><span aria-hidden="true">✓</span> {text}</li>;
  const busy = (key: string, text: React.ReactNode) => <li key={key} className="c-step"><span className="c-spin" aria-hidden="true" /> {text}</li>;
  const plain = (key: string, text: React.ReactNode) => <li key={key} className="c-step">{text}</li>;
  let run = 0;
  const lines = work.map((s, i) => {
    const last = i === work.length - 1;
    if (s.step === 'agent') {
      const text = tp('agent');
      return last && state === 'busy' ? busy(`w${i}`, text) : last && state === 'failed' ? plain(`w${i}`, text) : done(`w${i}`, tp('agentDone'));
    }
    if (s.step === 'lookup') {
      const object = pretty(s.object);
      return last && state === 'busy' ? busy(`w${i}`, t('lookup', { object }))
        : last && state === 'failed' ? plain(`w${i}`, t('lookup', { object })) : done(`w${i}`, t('looked', { object }));
    }
    const src = matched?.[run++];
    const report = src?.reportName ?? s.reportName ?? '';
    if (last && state === 'busy') return busy(`w${i}`, t('running', { report }));
    if (last && state === 'failed') return plain(`w${i}`, t('running', { report }));
    return done(`w${i}`, src
      ? t.rich('ran', { report, period: periodLabel(src.period, locale), b: (c) => <b>{c}</b> })
      : t.rich('ranNoPeriod', { report, b: (c) => <b>{c}</b> }));
  });
  return (
    <ul className="c-steps" role="status" aria-live="polite">
      {!reportish ? null : runCount > 0 || work.length > 0 ? done('found', t('found')) : state === 'busy' ? busy('finding', t('finding')) : null}
      {lines}
    </ul>
  );
}
