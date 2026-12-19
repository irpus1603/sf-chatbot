import { useTranslations } from 'next-intl';

export function LoginCard() {
  const t = useTranslations('login');
  const app = useTranslations('app');
  return (
    <div className="g-auth__card g-glass">
      <div className="g-auth__badge">
        <span className="g-auth__badge-icon" aria-hidden="true">◆</span>
        {app('name')}
      </div>
      <h1 className="g-title" style={{ marginBottom: 8 }}>{t('title')}</h1>
      <p style={{ margin: '0 0 20px', color: 'var(--g-ink-2)' }}>{t('lead')}</p>
      {/* An API route that redirects to Salesforce: a plain link, not client navigation. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a className="g-btn g-btn--primary g-btn--block" href="/api/auth/login">{t('button')}</a>
      <p className="g-auth__note" style={{ marginTop: 14 }}>{t('note')}</p>
    </div>
  );
}
