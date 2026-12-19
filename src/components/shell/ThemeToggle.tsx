'use client';

import { useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { writeStored } from '@/lib/storage';

type Theme = 'light' | 'dark';
const KEY = 'theme';
const listeners = new Set<() => void>();

const current = (): Theme => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };

export function ThemeToggle() {
  const t = useTranslations('topbar');
  const theme = useSyncExternalStore(subscribe, current, () => 'light' as Theme);
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      className="g-icon-btn"
      aria-label={next === 'dark' ? t('themeToDark') : t('themeToLight')}
      onClick={() => {
        document.documentElement.dataset.theme = next;
        writeStored(KEY, next);
        listeners.forEach((l) => l());
      }}
    >
      <span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
    </button>
  );
}
