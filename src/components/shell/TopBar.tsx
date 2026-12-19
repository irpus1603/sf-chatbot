'use client';

import { useTranslations } from 'next-intl';
import { LocaleSwitch } from './LocaleSwitch';
import { ThemeToggle } from './ThemeToggle';

export function TopBar({ title, onMenu, menuOpen = false }: { title: string; onMenu?: () => void; menuOpen?: boolean }) {
  const t = useTranslations('topbar');
  return (
    <header className="g-navbar">
      {onMenu && (
        <button type="button" className="g-icon-btn g-menu-btn" aria-label={t('menu')} aria-expanded={menuOpen} onClick={onMenu}>
          <span aria-hidden="true">☰</span>
        </button>
      )}
      <h1 className="g-title">{title}</h1>
      <div className="g-spacer" />
      <LocaleSwitch />
      <ThemeToggle />
    </header>
  );
}
