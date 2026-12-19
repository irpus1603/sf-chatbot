'use client';

import { useTranslations } from 'next-intl';
import type { ErrorCode } from '@/server/types';
import { useShell } from '@/components/shell/AppShell';

export function ErrorNotice({ code, closest, folder, onAsk, busy = false }: { code: ErrorCode; closest?: string[]; folder: string; onAsk: (q: string) => void; busy?: boolean }) {
  const t = useTranslations('chat.errors');
  const side = useTranslations('sidebar');
  const { openReports } = useShell();
  return (
    <div className="c-error" role="alert">
      <p>{code === 'NO_ACCESS' ? t('NO_ACCESS', { folder }) : t(code)}</p>
      {code === 'NO_MATCH' && (
        <>
          {closest && closest.length > 0 && (
            <>
              <p className="c-error__label">{t('NO_MATCH_closest')}</p>
              <div className="c-chips">
                {closest.map((name) => (
                  <button key={name} type="button" className="c-chip" disabled={busy} onClick={() => onAsk(side('starter', { name }))}>{name}</button>
                ))}
              </div>
            </>
          )}
          <a className="c-error__link" href="#sidebar-reports" onClick={(e) => { e.preventDefault(); openReports(); }}>{t('NO_MATCH_reports')}</a>
        </>
      )}
      {code === 'SESSION_EXPIRED' && (
        /* eslint-disable-next-line @next/next/no-html-link-for-pages */
        <a className="g-btn g-btn--primary" href="/api/auth/login">{t('SESSION_EXPIRED_button')}</a>
      )}
    </div>
  );
}
