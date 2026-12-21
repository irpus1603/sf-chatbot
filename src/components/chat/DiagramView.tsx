'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Diagram } from '@/server/answer/compose';
import type { ChartTheme } from './chartOptions';
import { buildDiagramOption } from './diagramOptions';

type ECharts = { setOption: (option: object, opts?: { notMerge?: boolean }) => void; resize: () => void; dispose: () => void };

/* Same design tokens as ChartView, read at render time so light and dark both work. */
const SERIES_VARS = ['--soca-chart-s1', '--soca-chart-s2', '--soca-chart-s3', '--soca-chart-s4', '--soca-chart-s5'];

function readTheme(): string {
  if (typeof document === 'undefined') return '';
  const cs = getComputedStyle(document.querySelector('.app-glass') ?? document.documentElement);
  const get = (v: string) => cs.getPropertyValue(v).trim();
  const theme: ChartTheme = {
    palette: SERIES_VARS.map(get).filter(Boolean),
    ink: get('--g-ink-2'), muted: get('--g-muted'), hair: get('--g-hair'),
    surface: get('--soca-surface'), tooltipBg: get('--g-glass-strong'),
  };
  return JSON.stringify(theme);
}

function subscribe(cb: () => void): () => void {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  mq?.addEventListener('change', cb);
  return () => { mo.disconnect(); mq?.removeEventListener('change', cb); };
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const FALLBACK: ChartTheme = { palette: [], ink: '', muted: '', hair: '', surface: '', tooltipBg: '' };

export function DiagramView({ diagram, onFail }: { diagram: Diagram; onFail?: () => void }) {
  const themeRaw = useSyncExternalStore(subscribe, readTheme, () => '');
  const motionOff = useSyncExternalStore(subscribe, reducedMotion, () => false);
  const boxRef = useRef<HTMLDivElement>(null);
  const [inst, setInst] = useState<ECharts | null>(null);
  const onFailRef = useRef(onFail);
  useEffect(() => { onFailRef.current = onFail; }, [onFail]);

  const theme = useMemo<ChartTheme>(() => {
    const th = themeRaw ? (JSON.parse(themeRaw) as ChartTheme) : null;
    if (!th) return FALLBACK;
    return { ...th, palette: th.palette.length === SERIES_VARS.length ? th.palette : FALLBACK.palette };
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
    }).catch(() => { if (!cancelled) onFailRef.current?.(); });
    return () => { cancelled = true; ro?.disconnect(); chartInst?.dispose(); setInst(null); };
  }, []);

  useEffect(() => {
    if (!inst) return;
    try {
      inst.setOption(buildDiagramOption(diagram, { theme, reducedMotion: motionOff }), { notMerge: true });
    } catch {
      onFailRef.current?.();
    }
  }, [inst, diagram, theme, motionOff]);

  return <div ref={boxRef} className="c-chart__canvas" />;
}
