'use client';

import { useTranslations } from 'next-intl';
import type { Answer } from '@/server/answer/compose';

export function FollowUpChips({ items, onAsk, disabled }: { items: Answer['followUps']; onAsk: (q: string) => void; disabled?: boolean }) {
  const t = useTranslations('chat.answer');
  if (items.length === 0) return null;
  return (
    <div className="c-chips" role="group" aria-label={t('followUps')}>
      {items.map((f) => (
        <button key={f.question} type="button" className="c-chip" disabled={disabled} onClick={() => onAsk(f.question)}>{f.label}</button>
      ))}
    </div>
  );
}
