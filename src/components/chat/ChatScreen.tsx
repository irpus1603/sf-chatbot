'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { Answer } from '@/server/answer/compose';
import type { ErrorCode } from '@/server/types';
import { askQuestion, pushRecent } from '@/lib/chatClient';
import { useShell } from '@/components/shell/AppShell';
import { AskBox } from './AskBox';
import { ProgressSteps, type StepEvent } from './ProgressSteps';
import type { ProviderId } from '@/lib/providers';
import { AnswerCard } from './AnswerCard';
import { ErrorNotice } from './ErrorNotice';

type ModelInfo = { provider: ProviderId; model: string };
type Turn = {
  id: number; question: string; steps: StepEvent[];
  answer?: Answer; model?: ModelInfo; error?: { code: ErrorCode; closest?: string[] };
};

/* The conversation lives in memory for this page only. "New question" in the shell changes
   `newId`, which remounts it empty. */
export function ChatScreen({ folder, currency }: { folder: string; currency: string }) {
  const { newId } = useShell();
  return <Conversation key={newId} folder={folder} currency={currency} />;
}

function Conversation({ folder, currency }: { folder: string; currency: string }) {
  const t = useTranslations('chat.empty');
  const locale = useLocale() as 'en' | 'id';
  const { draft, draftId } = useShell();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const nextId = useRef(1);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' }); }, [turns]);

  const ask = useCallback(async (question: string) => {
    if (busy) return;
    const id = nextId.current++;
    pushRecent(question);
    setBusy(true);
    setTurns((ts) => [...ts, { id, question, steps: [] }]);
    const patch = (fn: (t: Turn) => Turn) => setTurns((ts) => ts.map((x) => (x.id === id ? fn(x) : x)));
    await askQuestion(question, locale, (e) => {
      if (e.type === 'step') patch((x) => ({ ...x, steps: [...x.steps, e] }));
      else if (e.type === 'conversation') return; // wired to the chat list in a later task
      else if (e.type === 'answer') patch((x) => ({ ...x, answer: e.answer, model: e.model }));
      else patch((x) => ({ ...x, error: { code: e.code, closest: e.closest } }));
    });
    // A stream that ends with neither an answer nor an error is a failure, not an endless spinner.
    patch((x) => (x.answer || x.error ? x : { ...x, error: { code: 'LLM_ERROR' } }));
    setBusy(false);
  }, [busy, locale]);

  return (
    <div className="c-screen">
      <div className="c-scroll">
      <div className="c-thread">
        {turns.length === 0 && (
          <div className="c-empty">
            <h1 className="g-title">{t('title')}</h1>
            <p>{t('lead')}</p>
          </div>
        )}
        {turns.map((turn) => (
          <section key={turn.id} className="c-turn">
            <p className="c-turn__q">{turn.question}</p>
            <ProgressSteps steps={turn.steps} locale={locale} sources={turn.answer?.sources} state={turn.answer ? 'done' : turn.error ? 'failed' : 'busy'} />
            {turn.answer && <AnswerCard answer={turn.answer} model={turn.model} currency={currency} onAsk={ask} busy={busy} />}
            {turn.error && <ErrorNotice code={turn.error.code} closest={turn.error.closest} folder={folder} onAsk={ask} busy={busy} />}
          </section>
        ))}
        <div ref={endRef} />
      </div>
      </div>
      <AskBox key={draftId} initial={draft} busy={busy} onAsk={ask} />
    </div>
  );
}
