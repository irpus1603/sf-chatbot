'use client';

import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useSyncExternalStore } from 'react';
import type { ApexOptions } from 'apexcharts';
import type { Answer } from '@/server/answer/compose';
import { formatValue } from '@/lib/format';

const ReactApexChart = dynamic(() => import('react-apexcharts'), {
  ssr: false,
  loading: () => <ChartLoading />,
});

function ChartLoading() {
  const t = useTranslations('chat.answer');
  return <div className="c-chart c-chart--loading" role="status">{t('chartLoading')}</div>;
}

/* The subset of the ApexCharts instance we use. */
export type ChartHandle = { dataURI: () => Promise<{ imgURI?: string } | { blob: Blob }> };

/* Colours come from the design tokens at render time, so light and dark both work. */
const SERIES_VARS = ['--soca-chart-s1', '--soca-chart-s2', '--soca-chart-s3', '--soca-chart-s4', '--soca-chart-s5'];

function readTheme(): string {
  if (typeof document === 'undefined') return '';
  const el = document.querySelector('.app-glass') ?? document.documentElement;
  const cs = getComputedStyle(el);
  const get = (v: string) => cs.getPropertyValue(v).trim();
  return JSON.stringify({
    palette: SERIES_VARS.map(get),
    ink: get('--g-muted'),
    grid: get('--g-hair'),
    mode: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  });
}

function subscribeTheme(cb: () => void): () => void {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => mo.disconnect();
}

export function ChartView({ chart, currency, onReady }: { chart: NonNullable<Answer['chart']>; currency: string; onReady: (c: ChartHandle) => void }) {
  const locale = useLocale() as 'en' | 'id';
  const t = useTranslations('chat.answer');
  const themeRaw = useSyncExternalStore(subscribeTheme, readTheme, () => '');
  const dataType = chart.unit === 'currency' ? 'currency' : 'number';
  const fmt = (v: number | null) => formatValue(v, dataType, locale, currency);

  const options = useMemo<ApexOptions>(() => {
    const th = themeRaw ? (JSON.parse(themeRaw) as { palette: string[]; ink: string; grid: string; mode: 'light' | 'dark' }) : null;
    const isPie = chart.type === 'pie';
    return {
      chart: {
        type: chart.type, toolbar: { show: false }, background: 'transparent', fontFamily: 'inherit',
        foreColor: th?.ink || undefined,
        animations: { enabled: false },
        events: { mounted: (ctx: ChartHandle) => onReady(ctx) },
      },
      theme: { mode: th?.mode ?? 'light' },
      colors: th && th.palette.every(Boolean) ? th.palette : undefined,
      legend: { show: true, position: 'bottom' },
      dataLabels: { enabled: isPie },
      stroke: { width: chart.type === 'line' ? 3 : 0, curve: 'straight' },
      grid: { borderColor: th?.grid || undefined },
      ...(isPie
        ? { labels: chart.categories, tooltip: { y: { formatter: (v: number) => fmt(v) } } }
        : {
            xaxis: { categories: chart.categories },
            yaxis: { labels: { formatter: (v: number) => fmt(v) } },
            tooltip: { y: { formatter: (v: number | null) => fmt(v) } },
            plotOptions: { bar: { borderRadius: 4, columnWidth: '55%' } },
          }),
    };
    // fmt is derived from locale/currency/unit, all listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart, themeRaw, locale, currency, onReady]);

  const series = chart.type === 'pie'
    ? chart.series[0]?.data.map((v) => v ?? 0) ?? []
    : chart.series.map((s) => ({ name: s.name, data: s.data }));

  return (
    <div className="c-chart" role="img" aria-label={t('chartLabel')}>
      <ReactApexChart type={chart.type} height={340} options={options} series={series as ApexOptions['series']} />
    </div>
  );
}
