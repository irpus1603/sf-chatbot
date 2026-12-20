'use client';

import { useTranslations } from 'next-intl';
import { RichText } from './RichText';

/* The AI's clarifying question with its choices as buttons. A click sends the choice as the next
   question in the same chat; typing a reply in the box works too. */
export function ClarifyCard({ question, choices, onAsk, busy = false }: {
  question: string; choices: string[]; onAsk: (q: string) => void; busy?: boolean;
}) {
  const t = useTranslations('chat.clarify');
  return (
    <div className="c-clarify" role="group" aria-label={t('label')}>
      <div className="c-clarify__q"><RichText text={question} /></div>
      {choices.length > 0 && (
        <>
          <div className="c-chips">
            {choices.map((c) => (
              <button key={c} type="button" className="c-chip" disabled={busy} onClick={() => onAsk(c)}>{c}</button>
            ))}
          </div>
          <p className="c-clarify__hint">{t('hint')}</p>
        </>
      )}
    </div>
  );
}
