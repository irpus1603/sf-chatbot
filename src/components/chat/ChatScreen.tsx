'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { Answer } from '@/server/answer/compose';
import type { ErrorCode } from '@/server/types';
import { askQuestion } from '@/lib/chatClient';
import { loadChat, refreshChats } from '@/lib/chats';
import { Link } from '@/i18n/navigation';
import { useShell } from '@/components/shell/AppShell';
import { RichText } from './RichText';
import { AskBox } from './AskBox';
import { ProgressSteps, type StepEvent } from './ProgressSteps';
import type { ProviderId } from '@/lib/providers';
import { AnswerCard } from './AnswerCard';
import { ErrorNotice } from './ErrorNotice';
import { ClarifyCard } from './ClarifyCard';

type ModelInfo = { provider: ProviderId; model: string };
type Turn = {
  id: number; question: string; steps: StepEvent[];
  answer?: Answer; model?: ModelInfo; error?: { code: ErrorCode; closest?: string[] };
  clarify?: { question: string; choices: string[] };
  reply?: string;
  /** Set for a turn loaded from history: when its data was fetched. */
  asOf?: string;
};

const asOfOf = (a: Answer, at: number) =>
  a.sources.map((s) => s.fetchedAt).filter((f) => !Number.isNaN(new Date(f).getTime())).sort().pop() ?? new Date(at).toISOString();

/* The conversation lives in memory for this page only. "New question" in the shell changes
   `newId`, which remounts it empty. */
export function ChatScreen({ folder, currency, chatId }: { folder: string; currency: string; chatId?: string }) {
  const { newId } = useShell();
  return <Conversation key={`${newId}:${chatId ?? ''}`} folder={folder} currency={currency} chatId={chatId} />;
}

function Conversation({ folder, currency, chatId }: { folder: string; currency: string; chatId?: string }) {
  const t = useTranslations('chat.empty');
  const h = useTranslations('chat.history');
  const [load, setLoad] = useState<'loading' | 'ready' | 'gone' | 'error'>(chatId ? 'loading' : 'ready');
  const convId = useRef<string | undefined>(chatId);
  const locale = useLocale() as 'en' | 'id';
  const { draft, draftId } = useShell();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const nextId = useRef(1);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!chatId) return;
    let live = true;
    loadChat(chatId).then((chat) => {
      if (!live) return;
      if (!chat) { setLoad('gone'); return; }
      const loaded: Turn[] = chat.turns.map((st) => ({
        id: nextId.current++, question: st.question, steps: [], answer: st.answer, error: st.error, model: st.model,
        clarify: st.clarify ? { question: st.clarify.question, choices: st.clarify.choices } : undefined,
        reply: st.reply,
        asOf: st.answer ? asOfOf(st.answer, st.at) : undefined,
      }));
      setTurns(loaded);
      setLoad('ready');
    }, () => { if (live) setLoad('error'); });
    return () => { live = false; };
  }, [chatId]);

  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' }); }, [turns]);

  const ask = useCallback(async (question: string) => {
    if (busy) return;
    const id = nextId.current++;
    setBusy(true);
    setTurns((ts) => [...ts, { id, question, steps: [] }]);
    const patch = (fn: (t: Turn) => Turn) => setTurns((ts) => ts.map((x) => (x.id === id ? fn(x) : x)));
    await askQuestion(question, locale, (e) => {
      if (e.type === 'step') patch((x) => ({ ...x, steps: [...x.steps, e] }));
      else if (e.type === 'conversation') {
        convId.current = e.id;
        /* history.replaceState (Next syncs it with the router) changes the address without a
           navigation, so this screen and its stream stay mounted. */
        window.history.replaceState(null, '', `/${locale}/c/${e.id}`);
        void refreshChats();
      }
      else if (e.type === 'answer') patch((x) => ({ ...x, answer: e.answer, model: e.model }));
      else if (e.type === 'clarify') patch((x) => ({ ...x, clarify: { question: e.question, choices: e.choices } }));
      else if (e.type === 'reply') patch((x) => ({ ...x, reply: e.text }));
      else patch((x) => ({ ...x, error: { code: e.code, closest: e.closest } }));
    }, { conversationId: convId.current });
    // A stream that ends with neither an answer nor an error is a failure, not an endless spinner.
    patch((x) => (x.answer || x.error || x.clarify || x.reply ? x : { ...x, error: { code: 'LLM_ERROR' } }));
    setBusy(false);
    void refreshChats();
  }, [busy, locale]);

  const fmt = new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const when = (iso: string) => fmt.format(new Date(iso));

  if (load === 'gone' || load === 'error') {
    return (
      <div className="c-screen">
        <div className="c-scroll"><div className="c-thread"><div className="c-empty">
          <p role="alert">{load === 'gone' ? h('gone') : h('loadError')}</p>
          <Link className="g-btn g-btn--primary" href="/">{h('newChat')}</Link>
        </div></div></div>
      </div>
    );
  }

  return (
    <div className="c-screen">
      <div className="c-scroll">
      <div className="c-thread">
        {load === 'loading' && <p className="g-empty" role="status">{h('loading')}</p>}
        {turns.length === 0 && load === 'ready' && (
          <div className="c-empty">
            <h1 className="g-title">{t('title')}</h1>
            <p>{t('lead')}</p>
          </div>
        )}
        {turns.map((turn) => (
          <section key={turn.id} className="c-turn">
            <p className="c-turn__q">{turn.question}</p>
            <ProgressSteps steps={turn.steps} locale={locale} sources={turn.answer?.sources} state={turn.answer || turn.clarify || turn.reply ? 'done' : turn.error ? 'failed' : 'busy'} />
            {turn.asOf && <p className="c-asof">{h('asOf', { time: when(turn.asOf) })}</p>}
            {turn.answer && <AnswerCard answer={turn.answer} model={turn.model} currency={currency} onAsk={ask} busy={busy} />}
            {turn.clarify && <ClarifyCard question={turn.clarify.question} choices={turn.clarify.choices} onAsk={ask} busy={busy} />}
            {turn.reply && <div className="c-clarify"><RichText text={turn.reply} /></div>}
            {turn.error && <ErrorNotice code={turn.error.code} closest={turn.error.closest} folder={folder} onAsk={ask} busy={busy} />}
          </section>
        ))}
        <div ref={endRef} />
      </div>
      </div>
      <AskBox key={draftId} initial={draft} busy={busy || load === 'loading'} onAsk={ask} />
    </div>
  );
}
