'use client';

import { useTranslations } from 'next-intl';
import type { Answer } from '@/server/answer/compose';

/* onShowTable: when given, adds a "Show as table" chip that switches the view (no new question). */
export function FollowUpChips({ items, onAsk, disabled, onShowTable }: {
  items: Answer['followUps']; onAsk: (q: string) => void; disabled?: boolean; onShowTable?: () => void;
}) {
  const t = useTranslations('chat.answer');
  if (items.length === 0 && !onShowTable) return null;
  return (
    <div className="c-chips" role="group" aria-label={t('followUps')}>
      {items.map((f) => (
        <button key={f.question} type="button" className="c-chip" disabled={disabled} onClick={() => onAsk(f.question)}>{f.label}</button>
      ))}
      {onShowTable && <button type="button" className="c-chip" onClick={onShowTable}>{t('showTable')}</button>}
    </div>
  );
}
