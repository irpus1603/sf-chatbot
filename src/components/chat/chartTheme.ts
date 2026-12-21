'use client';

import { useMemo, useSyncExternalStore } from 'react';
import type { ChartTheme } from './chartOptions';

/* Colours come from the design tokens at render time, so light and dark both work.
   Shared by ChartView and DiagramView. */
const SERIES_VARS = ['--soca-chart-s1', '--soca-chart-s2', '--soca-chart-s3', '--soca-chart-s4', '--soca-chart-s5'];

export function readTheme(): string {
  if (typeof document === 'undefined') return '';
  const el = document.querySelector('.app-glass') ?? document.documentElement;
  const cs = getComputedStyle(el);
  const get = (v: string) => cs.getPropertyValue(v).trim();
  const theme: ChartTheme = {
    palette: SERIES_VARS.map(get).filter(Boolean),
    ink: get('--g-ink-2'),
    muted: get('--g-muted'),
    hair: get('--g-hair'),
    surface: get('--soca-surface'),
    tooltipBg: get('--g-glass-strong'),
  };
  return JSON.stringify(theme);
}

export function subscribeTheme(cb: () => void): () => void {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  mq?.addEventListener('change', cb);
  return () => { mo.disconnect(); mq?.removeEventListener('change', cb); };
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/* When tokens are missing (tests, or a page outside .app-glass) ECharts' own defaults apply. */
export const FALLBACK: ChartTheme = { palette: [], ink: '', muted: '', hair: '', surface: '', tooltipBg: '' };

export function useChartTheme(): { theme: ChartTheme; motionOff: boolean } {
  const themeRaw = useSyncExternalStore(subscribeTheme, readTheme, () => '');
  const motionOff = useSyncExternalStore(subscribeTheme, reducedMotion, () => false);
  const theme = useMemo<ChartTheme>(() => {
    const th = themeRaw ? (JSON.parse(themeRaw) as ChartTheme) : null;
    if (!th) return FALLBACK;
    return {
      palette: th.palette.length === SERIES_VARS.length ? th.palette : FALLBACK.palette,
      ink: th.ink || FALLBACK.ink, muted: th.muted || FALLBACK.muted, hair: th.hair || FALLBACK.hair,
      surface: th.surface || FALLBACK.surface, tooltipBg: th.tooltipBg || FALLBACK.tooltipBg,
    };
  }, [themeRaw]);
  return { theme, motionOff };
}
