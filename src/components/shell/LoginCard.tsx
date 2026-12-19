import { useTranslations } from 'next-intl';

const LOGIN_ERRORS = new Set(['denied', 'SESSION_EXPIRED', 'AUTH_ERROR', 'SF_UNAVAILABLE']);

/* error: the ?error= value from the OAuth callback; unknown values get a generic message. */
export function LoginCard({ error }: { error?: string }) {
  const t = useTranslations('login');
  const app = useTranslations('app');
  const errorKey = error ? (LOGIN_ERRORS.has(error) ? error : 'generic') : null;
  return (
    <div className="g-auth__card g-glass">
      <div className="g-auth__badge">
        <span className="g-auth__badge-icon" aria-hidden="true">◆</span>
        {app('name')}
      </div>
      <h1 className="g-title" style={{ marginBottom: 8 }}>{t('title')}</h1>
      <p style={{ margin: '0 0 20px', color: 'var(--g-ink-2)' }}>{t('lead')}</p>
      {errorKey && <p className="c-error" role="alert" style={{ marginBottom: 16 }}>{t(`errors.${errorKey}`)}</p>}
      {/* An API route that redirects to Salesforce: a plain link, not client navigation. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a className="g-btn g-btn--primary g-btn--block" href="/api/auth/login">{t('button')}</a>
      <p className="g-auth__note" style={{ marginTop: 14 }}>{t('note')}</p>
    </div>
  );
}
