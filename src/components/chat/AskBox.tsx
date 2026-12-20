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
    <form className="c-ask g-glass" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <label className="c-sr" htmlFor="ask-box">{t('label')}</label>
      <textarea
        id="ask-box" ref={ref} className="c-ask__input" rows={1} maxLength={500} value={value}
        placeholder={t('placeholder')} aria-describedby="ask-hint"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
        }}
      />
      <div className="c-ask__row">
        <span id="ask-hint" className="c-ask__hint">{t('hint')}</span>
        <button type="submit" className="g-btn g-btn--primary" disabled={busy || !value.trim()}>{t('send')}</button>
      </div>
    </form>
  );
}
