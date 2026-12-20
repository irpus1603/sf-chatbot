'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { buildChartOption, type ChartData, type ChartTheme } from './chartOptions';

/* What AnswerCard needs from the chart: a PNG for the download button. */
export type ChartHandle = { dataURI: () => Promise<{ imgURI?: string } | { blob: Blob }> };

type ECharts = {
  setOption: (option: object, opts?: { notMerge?: boolean }) => void;
  resize: () => void;
  dispose: () => void;
  getDataURL: (opts: { type: 'png'; pixelRatio: number; backgroundColor: string }) => string;
};

/* Colours come from the design tokens at render time, so light and dark both work. */
const SERIES_VARS = ['--soca-chart-s1', '--soca-chart-s2', '--soca-chart-s3', '--soca-chart-s4', '--soca-chart-s5'];

function readTheme(): string {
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

function subscribeTheme(cb: () => void): () => void {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  mq?.addEventListener('change', cb);
  return () => { mo.disconnect(); mq?.removeEventListener('change', cb); };
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/* When tokens are missing (tests, or a page outside .app-glass) ECharts' own defaults apply. */
const FALLBACK: ChartTheme = { palette: [], ink: '', muted: '', hair: '', surface: '', tooltipBg: '' };

export function ChartView({ chart, currency, onReady, onFail }: { chart: ChartData; currency: string; onReady: (c: ChartHandle) => void; onFail?: () => void }) {
  const locale = useLocale() as 'en' | 'id';
  const t = useTranslations('chat.answer');
  const themeRaw = useSyncExternalStore(subscribeTheme, readTheme, () => '');
  const motionOff = useSyncExternalStore(subscribeTheme, reducedMotion, () => false);
  const boxRef = useRef<HTMLDivElement>(null);
  const [inst, setInst] = useState<ECharts | null>(null);
  const [failed, setFailed] = useState(false);
  // Latest onFail without re-running the effects that call it.
  const onFailRef = useRef(onFail);
  useEffect(() => { onFailRef.current = onFail; }, [onFail]);

  const theme = useMemo<ChartTheme>(() => {
    const th = themeRaw ? (JSON.parse(themeRaw) as ChartTheme) : null;
    if (!th) return FALLBACK;
    return {
      palette: th.palette.length === SERIES_VARS.length ? th.palette : FALLBACK.palette,
      ink: th.ink || FALLBACK.ink, muted: th.muted || FALLBACK.muted, hair: th.hair || FALLBACK.hair,
      surface: th.surface || FALLBACK.surface, tooltipBg: th.tooltipBg || FALLBACK.tooltipBg,
    };
  }, [themeRaw]);

  // Init once on the client; ECharts is imported lazily so it never runs on the server.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    let chartInst: ECharts | null = null;
    let ro: ResizeObserver | null = null;
    let cancelled = false;
    import('./echarts').then(({ init }) => {
      if (cancelled) return;
      chartInst = init(el, undefined, { renderer: 'canvas' }) as unknown as ECharts;
      ro = new ResizeObserver(() => chartInst?.resize());
      ro.observe(el);
      setInst(chartInst);
    }).catch(() => {
      if (cancelled) return;
      setFailed(true);
      onFailRef.current?.();
    });
    return () => {
      cancelled = true;
      ro?.disconnect();
      chartInst?.dispose();
      setInst(null);
    };
  }, []);

  useEffect(() => {
    if (!inst) return;
    try {
      inst.setOption(buildChartOption(chart, { theme, locale, currency, otherLabel: t('chartOther'), reducedMotion: motionOff }), { notMerge: true });
    } catch {
      onFailRef.current?.();
    }
  }, [inst, chart, theme, locale, currency, motionOff, t]);

  useEffect(() => {
    if (!inst) return;
    onReady({ dataURI: async () => ({ imgURI: inst.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: theme.surface || 'transparent' }) }) });
  }, [inst, onReady, theme.surface]);

  return (
    <div className="c-chart" role="img" aria-label={t('chartLabel')}>
      <div ref={boxRef} className="c-chart__canvas" />
      {!inst && (
        <div className="c-chart__status" role="status">{failed ? t('chartUnavailable') : t('chartLoading')}</div>
      )}
    </div>
  );
}
