'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

const MAX_HEIGHT = 124; // about six lines at 14px / 1.45

/* The parent remounts this (new key) when the sidebar fills the box, so `initial` is enough. */
export function AskBox({ initial = '', busy, onAsk }: { initial?: string; busy: boolean; onAsk: (q: string) => void }) {
  const t = useTranslations('chat.ask');
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  // Grow with the content up to about six lines, then scroll. Also runs after a send (value is '').
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [value]);
  const submit = () => {
    const q = value.trim();
    if (!q || busy) return;
    onAsk(q);
    setValue('');
  };
  return (
    <form className="c-ask" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <label className="c-sr" htmlFor="ask-box">{t('label')}</label>
      <div className="c-ask__bar">
        <textarea
          id="ask-box" ref={ref} className="c-ask__input" rows={1} maxLength={500} value={value}
          placeholder={t('placeholder')} aria-describedby="ask-hint" enterKeyHint="send"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
          }}
        />
        <button type="submit" className="c-ask__send" aria-label={t('send')} title={t('send')} disabled={busy || !value.trim()}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
            <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <span id="ask-hint" className="c-ask__hint">{t('hint')}</span>
    </form>
  );
}
