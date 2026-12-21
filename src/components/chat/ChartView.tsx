'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { buildChartOption, type ChartData } from './chartOptions';
import { useChartTheme } from './chartTheme';

/* What AnswerCard needs from the chart: a PNG for the download button. */
export type ChartHandle = { dataURI: () => Promise<{ imgURI?: string } | { blob: Blob }> };

type ECharts = {
  setOption: (option: object, opts?: { notMerge?: boolean }) => void;
  resize: () => void;
  dispose: () => void;
  getDataURL: (opts: { type: 'png'; pixelRatio: number; backgroundColor: string }) => string;
};

export function ChartView({ chart, currency, onReady, onFail }: { chart: ChartData; currency: string; onReady: (c: ChartHandle) => void; onFail?: () => void }) {
  const locale = useLocale() as 'en' | 'id';
  const t = useTranslations('chat.answer');
  const { theme, motionOff } = useChartTheme();
  const boxRef = useRef<HTMLDivElement>(null);
  const [inst, setInst] = useState<ECharts | null>(null);
  const [failed, setFailed] = useState(false);
  // Latest onFail without re-running the effects that call it.
  const onFailRef = useRef(onFail);
  useEffect(() => { onFailRef.current = onFail; }, [onFail]);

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
