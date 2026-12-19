'use client'; // Error boundaries must be Client Components

import { useTranslations } from 'next-intl';

/* Boundary for the signed-in pages. Shows a localized message only: the error itself may hold
   server or user data and is never rendered or logged here. */
export default function AppErrorBoundary({ retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations('boundary');
  return (
    <div className="c-screen">
      <div className="c-thread">
        <div className="c-error" role="alert">
          <p><b>{t('title')}</b></p>
          <p>{t('lead')}</p>
          <button type="button" className="g-btn" onClick={() => retry()}>{t('retry')}</button>
        </div>
      </div>
    </div>
  );
}
