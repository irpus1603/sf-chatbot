/* Builds the ECharts option for an answer's chart. Pure (no DOM, no echarts import), so it is
   unit-tested on its own. Names and categories come from Salesforce data: they only reach
   HTML through escapeHtml (tooltip) or as canvas text (axis, legend, pie labels). */
import type { Answer } from '@/server/answer/compose';
import { formatValue } from '@/lib/format';

export type ChartData = NonNullable<Answer['chart']>;
export type ChartTheme = {
  palette: string[];
  ink: string;      // --g-ink-2: tooltip and legend text
  muted: string;    // --g-muted: axis labels
  hair: string;     // --g-hair: grid lines, tooltip border
  surface: string;  // --soca-surface: slice borders, PNG background
  tooltipBg: string; // --g-glass-strong
};
export type ChartContext = {
  theme: ChartTheme;
  locale: 'en' | 'id';
  currency: string;
  otherLabel: string;
  reducedMotion: boolean;
};

type Option = Record<string, unknown>;

const MAX_VERTICAL_CATEGORIES = 8;
const MAX_LABEL_CHARS = 14;
const ZOOM_OVER = 12;
const ZOOM_WINDOW = 12;
const MAX_SLICES = 8;
/* A slice needs its own colour to be identifiable, so a smaller palette caps the slices too. */
export const maxSlices = (paletteSize: number) => Math.max(2, Math.min(MAX_SLICES, paletteSize || MAX_SLICES));
const MIN_LABEL_PERCENT = 4;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function isHorizontalBars(chart: ChartData): boolean {
  return chart.type === 'bar'
    && (chart.categories.length > MAX_VERTICAL_CATEGORIES || chart.categories.some((c) => c.length > MAX_LABEL_CHARS));
}

/* Largest slices first; past the limit the tail becomes one "Other" slice. */
export function foldPie(categories: string[], values: (number | null)[], otherLabel: string, limit = MAX_SLICES): { name: string; value: number }[] {
  const items = categories
    .map((name, i) => ({ name, value: Math.max(0, values[i] ?? 0) }))
    .sort((a, b) => b.value - a.value);
  if (items.length <= limit) return items;
  const head = items.slice(0, limit - 1);
  const rest = items.slice(limit - 1).reduce((s, x) => s + x.value, 0);
  return [...head, { name: otherLabel, value: rest }];
}

function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

const dot = (color: string) =>
  `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;background:${escapeHtml(color)}"></span>`;

export function buildChartOption(chart: ChartData, ctx: ChartContext): Option {
  const { theme, locale, currency, reducedMotion } = ctx;
  const fmt = (v: number | null) => formatValue(v, chart.unit === 'currency' ? 'currency' : 'number', locale, currency);
  const textStyle = { fontFamily: 'inherit', fontSize: 12, color: theme.ink };

  const common: Option = {
    ...(theme.palette.length ? { color: theme.palette } : {}),
    backgroundColor: 'transparent',
    textStyle,
    aria: { enabled: true, decal: { show: false } },
    animation: !reducedMotion,
    animationDuration: 400,
    animationDurationUpdate: 300,
    animationEasing: 'cubicOut',
    animationEasingUpdate: 'cubicOut',
  };
  const tooltipBase = {
    confine: true,
    backgroundColor: theme.tooltipBg,
    borderColor: theme.hair,
    borderWidth: 1,
    padding: [8, 12],
    textStyle: { ...textStyle, fontSize: 12.5 },
    extraCssText: 'border-radius:10px;box-shadow:0 8px 24px rgba(20,24,44,0.14);backdrop-filter:blur(16px);',
  };
  const legendBase = {
    type: 'scroll',
    icon: 'roundRect',
    itemWidth: 10,
    itemHeight: 10,
    itemGap: 14,
    textStyle: { ...textStyle },
    pageTextStyle: { color: theme.muted },
    pageIconColor: theme.ink,
    pageIconInactiveColor: theme.hair,
  };

  if (chart.type === 'pie') {
    const data = foldPie(chart.categories, chart.series[0]?.data ?? [], ctx.otherLabel, maxSlices(theme.palette.length));
    const total = data.reduce((s, d) => s + d.value, 0);
    return {
      ...common,
      tooltip: {
        ...tooltipBase,
        trigger: 'item',
        formatter: (p: { name: string; value: number; percent: number; color: string }) =>
          `${dot(p.color)}<b>${escapeHtml(String(p.name))}</b><br/>${escapeHtml(fmt(p.value))} · ${p.percent.toFixed(1)}%`,
      },
      legend: { ...legendBase, show: true, bottom: 0, left: 'center' },
      series: [{
        type: 'pie',
        name: chart.series[0]?.name ?? '',
        radius: ['48%', '72%'],
        center: ['50%', '46%'],
        avoidLabelOverlap: true,
        percentPrecision: 1,
        itemStyle: { borderColor: theme.surface, borderWidth: 2, borderRadius: 4 },
        label: { show: true, formatter: '{b}\n{d}%', color: theme.ink, fontSize: 12, lineHeight: 16 },
        labelLine: { length: 10, length2: 10, lineStyle: { color: theme.hair } },
        emphasis: { scale: true, scaleSize: 6, label: { fontWeight: 'bold' } },
        data: data.map((d) =>
          total > 0 && (d.value / total) * 100 < MIN_LABEL_PERCENT
            ? { ...d, label: { show: false }, labelLine: { show: false } }
            : d),
      }],
    };
  }

  const horizontal = isHorizontalBars(chart);
  const multi = chart.series.length >= 2;
  const n = chart.categories.length;
  const zoom = n > ZOOM_OVER;

  const categoryAxis = {
    type: 'category',
    data: chart.categories,
    axisTick: { show: false },
    axisLine: { show: true, lineStyle: { color: theme.hair } },
    axisLabel: { color: theme.muted, fontSize: 12, hideOverlap: true, ...(horizontal ? { width: 140, overflow: 'truncate' } : {}) },
    ...(horizontal ? { inverse: true } : {}),
    boundaryGap: chart.type === 'bar',
  };
  const valueAxis = {
    type: 'value',
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { color: theme.muted, fontSize: 12, formatter: (v: number) => fmt(v) },
    splitLine: { lineStyle: { color: theme.hair, type: 'dashed' } },
  };

  const axisKey = horizontal ? { yAxisIndex: 0 } : { xAxisIndex: 0 };
  const dataZoom = zoom
    ? [
        { type: 'inside', ...axisKey, startValue: 0, endValue: ZOOM_WINDOW - 1, zoomOnMouseWheel: 'shift', moveOnMouseWheel: true },
        {
          type: 'slider', ...axisKey, startValue: 0, endValue: ZOOM_WINDOW - 1,
          ...(horizontal ? { orient: 'vertical', right: 6, width: 12, top: multi ? 36 : 12, bottom: 12 } : { height: 14, bottom: 6 }),
          brushSelect: false, showDetail: false, showDataShadow: false,
          borderColor: 'transparent', backgroundColor: theme.hair, fillerColor: withAlpha(theme.palette[0] ?? '', 0.18),
          handleSize: '100%', handleStyle: { color: theme.surface, borderColor: theme.hair },
          moveHandleSize: 0,
        },
      ]
    : undefined;

  const series = chart.series.map((s, i) => {
    const color = theme.palette[i % Math.max(1, theme.palette.length)] ?? '';
    if (chart.type === 'line') {
      return {
        type: 'line',
        name: s.name,
        data: s.data,
        smooth: false,
        lineStyle: { width: 2 },
        symbol: 'circle',
        symbolSize: 8,
        showSymbol: n < 2,
        emphasis: { focus: multi ? 'series' : 'none', scale: 1.25 },
        ...(multi ? {} : {
          areaStyle: {
            color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: withAlpha(color, 0.22) }, { offset: 1, color: withAlpha(color, 0) }] },
          },
        }),
      };
    }
    return {
      type: 'bar',
      name: s.name,
      data: s.data,
      barMaxWidth: 32,
      barGap: '8%',
      barCategoryGap: '35%',
      itemStyle: { borderRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0] },
      emphasis: { focus: multi ? 'series' : 'none' },
    };
  });

  return {
    ...common,
    grid: { left: 8, right: horizontal && zoom ? 30 : 16, top: multi ? 40 : 16, bottom: !horizontal && zoom ? 34 : 8 },
    legend: { ...legendBase, show: multi, top: 0, left: 'center' },
    tooltip: {
      ...tooltipBase,
      trigger: 'axis',
      axisPointer: chart.type === 'line'
        ? { type: 'cross', lineStyle: { color: theme.muted, type: 'dashed' }, crossStyle: { color: theme.muted }, label: { show: false } }
        : { type: 'shadow', shadowStyle: { color: withAlpha(theme.palette[0] ?? '', 0.06) } },
      formatter: (params: { axisValueLabel?: string; name?: string; seriesName: string; value: number | null; color: string }[]) => {
        const list = Array.isArray(params) ? params : [params];
        const title = escapeHtml(String(list[0]?.axisValueLabel ?? list[0]?.name ?? ''));
        const rows = list.map((p) =>
          `<div style="display:flex;align-items:center;gap:12px;justify-content:space-between">`
          + `<span>${dot(p.color)}${escapeHtml(String(p.seriesName))}</span><b>${escapeHtml(fmt(p.value))}</b></div>`);
        return `<div style="font-weight:600;margin-bottom:4px">${title}</div>${rows.join('')}`;
      },
    },
    xAxis: horizontal ? valueAxis : categoryAxis,
    yAxis: horizontal ? categoryAxis : valueAxis,
    ...(dataZoom ? { dataZoom } : {}),
    series,
  };
}
