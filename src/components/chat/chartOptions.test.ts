import { describe, expect, it } from 'vitest';
import { buildChartOption, escapeHtml, foldPie, isHorizontalBars, type ChartData, type ChartTheme } from './chartOptions';

const theme: ChartTheme = {
  palette: ['#3364f6', '#e8833a', '#16a394', '#8b6cdc', '#4cae5c'],
  ink: '#3e4350', muted: '#565c6a', hair: 'rgb(22 26 40 / 0.1)', surface: '#ffffff', tooltipBg: 'rgb(255 255 255 / 0.82)',
};
const base = { theme, locale: 'en' as const, currency: 'IDR', otherLabel: 'Other', reducedMotion: false };

const bar = (categories: string[], series = [{ key: 's', name: 'Revenue', data: categories.map((_, i) => (i + 1) * 100) }]): ChartData =>
  ({ type: 'bar', categories, series, unit: 'currency' });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const opt = (chart: ChartData, over: Partial<typeof base> = {}) => buildChartOption(chart, { ...base, ...over }) as Any;

describe('buildChartOption: bar', () => {
  it('stays vertical for a few short categories, with rounded data ends and thin bars', () => {
    const o = opt(bar(['Cloud', 'Voice', 'Data']));
    expect(o.xAxis.type).toBe('category');
    expect(o.yAxis.type).toBe('value');
    expect(o.series[0].itemStyle.borderRadius).toEqual([4, 4, 0, 0]);
    expect(o.series[0].barMaxWidth).toBeLessThanOrEqual(32);
    expect(o.dataZoom).toBeUndefined();
  });

  it('switches to horizontal bars for long labels', () => {
    const chart = bar(['Enterprise Connectivity Solutions', 'Voice']);
    expect(isHorizontalBars(chart)).toBe(true);
    const o = opt(chart);
    expect(o.yAxis.type).toBe('category');
    expect(o.yAxis.inverse).toBe(true);
    expect(o.xAxis.type).toBe('value');
    expect(o.series[0].itemStyle.borderRadius).toEqual([0, 4, 4, 0]);
  });

  it('switches to horizontal bars for more than 8 categories', () => {
    const cats = Array.from({ length: 9 }, (_, i) => `C${i}`);
    expect(isHorizontalBars(bar(cats))).toBe(true);
    expect(isHorizontalBars(bar(cats.slice(0, 8)))).toBe(false);
  });

  it('adds inside + slider zoom when there are more than 12 categories', () => {
    const cats = Array.from({ length: 13 }, (_, i) => `C${i}`);
    const o = opt(bar(cats));
    expect(o.dataZoom.map((d: Any) => d.type).sort()).toEqual(['inside', 'slider']);
    expect(o.dataZoom.every((d: Any) => d.yAxisIndex === 0)).toBe(true);
    expect(opt(bar(cats.slice(0, 12))).dataZoom).toBeUndefined();
  });

  it('zooms the x axis on a long line chart', () => {
    const cats = Array.from({ length: 20 }, (_, i) => `M${i}`);
    const o = opt({ ...bar(cats), type: 'line' });
    expect(o.dataZoom.every((d: Any) => d.xAxisIndex === 0)).toBe(true);
  });

  it('hides the legend for one series and shows it for two', () => {
    expect(opt(bar(['A', 'B'])).legend.show).toBe(false);
    const two = bar(['A', 'B'], [{ key: 'a', name: 'Won', data: [1, 2] }, { key: 'b', name: 'Lost', data: [3, 4] }]);
    expect(opt(two).legend.show).toBe(true);
  });

  it('uses the palette in fixed order and ink tokens for text', () => {
    const o = opt(bar(['A', 'B']));
    expect(o.color).toEqual(theme.palette);
    expect(o.xAxis.axisLabel.color).toBe(theme.muted);
    expect(o.yAxis.splitLine.lineStyle.color).toBe(theme.hair);
    expect(o.yAxis.axisLine.show).toBe(false);
  });

  it('formats compact axis labels with the currency', () => {
    const o = opt(bar(['A', 'B']));
    expect(o.yAxis.axisLabel.formatter(1_200_000)).toMatch(/1\.2M/);
    expect(o.yAxis.axisLabel.formatter(1_200_000)).toMatch(/IDR|Rp/);
  });
});

describe('buildChartOption: tooltip', () => {
  it('escapes HTML in category and series names and formats currency', () => {
    const chart = bar(['<img src=x onerror=alert(1)>'], [{ key: 's', name: '<b>Rev</b>', data: [1_500_000] }]);
    const o = opt(chart);
    const html: string = o.tooltip.formatter([{ axisValueLabel: chart.categories[0], seriesName: '<b>Rev</b>', value: 1_500_000, color: '#3364f6', dataIndex: 0 }]);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>Rev');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;b&gt;Rev&lt;/b&gt;');
    expect(html).toContain('Rp 1.5M');
    expect(o.tooltip.confine).toBe(true);
  });

  it('escapes pie slice names', () => {
    const o = opt({ type: 'pie', categories: ['"><script>'], series: [{ key: 's', name: 'Rev', data: [10] }], unit: 'number' });
    const html: string = o.tooltip.formatter({ name: '"><script>', value: 10, percent: 100, color: '#3364f6' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;&gt;&lt;script&gt;');
  });

  it('escapeHtml covers the five special characters', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  });
});

describe('buildChartOption: pie', () => {
  const pie = (n: number): ChartData => ({
    type: 'pie', categories: Array.from({ length: n }, (_, i) => `S${i}`),
    series: [{ key: 's', name: 'Rev', data: Array.from({ length: n }, (_, i) => n - i) }], unit: 'number',
  });

  it('is a donut with surface-coloured borders and an always-on legend', () => {
    const o = opt(pie(3));
    expect(o.series[0].radius).toEqual(['48%', '72%']);
    expect(o.series[0].itemStyle.borderColor).toBe(theme.surface);
    expect(o.series[0].itemStyle.borderWidth).toBe(2);
    expect(o.legend.show).toBe(true);
  });

  it('folds more than 8 slices into a localized Other', () => {
    const eight = { ...theme, palette: [...theme.palette, '#111111', '#222222', '#333333'] };
    const data = opt(pie(11), { otherLabel: 'Lainnya', theme: eight }).series[0].data;
    expect(data).toHaveLength(8);
    expect(data[7].name).toBe('Lainnya');
    // slices 7..10 have values 4,3,2,1
    expect(data[7].value).toBe(10);
    expect(opt(pie(8), { theme: eight }).series[0].data).toHaveLength(8);
  });

  it('never has more slices than palette colours', () => {
    const data = opt(pie(7)).series[0].data;
    expect(data).toHaveLength(5);
    expect(data[4]).toEqual({ name: 'Other', value: 3 + 2 + 1 });
    expect(foldPie(['A', 'B', 'C'], [1, 3, 2], 'Other')).toEqual([{ name: 'B', value: 3 }, { name: 'C', value: 2 }, { name: 'A', value: 1 }]);
  });

  it('hides labels on slices under 4%', () => {
    const data = foldPie(['Big', 'Tiny'], [97, 3], 'Other');
    const o = opt({ type: 'pie', categories: ['Big', 'Tiny'], series: [{ key: 's', name: 'Rev', data: [97, 3] }], unit: 'number' });
    expect(data).toHaveLength(2);
    expect(o.series[0].data.find((d: Any) => d.name === 'Tiny').label.show).toBe(false);
    expect(o.series[0].data.find((d: Any) => d.name === 'Big').label).toBeUndefined();
  });
});

describe('buildChartOption: line and motion', () => {
  it('draws 2px lines with hover markers and an area fill for one series', () => {
    const o = opt({ ...bar(['Jan', 'Feb', 'Mar']), type: 'line' });
    expect(o.series[0].lineStyle.width).toBe(2);
    // small dots, 8px on hover
    expect(o.series[0].symbolSize * o.series[0].emphasis.scale).toBeGreaterThanOrEqual(8);
    expect(o.series[0].areaStyle).toBeDefined();
    expect(o.tooltip.axisPointer.type).toBe('cross');
  });

  it('has no area fill for several series', () => {
    const o = opt({ type: 'line', categories: ['Jan', 'Feb'], series: [{ key: 'a', name: 'A', data: [1, 2] }, { key: 'b', name: 'B', data: [2, 1] }], unit: 'number' });
    expect(o.series.every((s: Any) => s.areaStyle === undefined)).toBe(true);
  });

  it('animates briefly, and not at all under reduced motion', () => {
    expect(opt(bar(['A'])).animationDuration).toBeLessThanOrEqual(400);
    expect(opt(bar(['A']), { reducedMotion: true }).animation).toBe(false);
  });

  it('enables aria', () => {
    expect(opt(bar(['A'])).aria.enabled).toBe(true);
  });
});

describe('buildChartOption: nulls, negatives and labels', () => {
  const pieOf = (categories: string[], data: (number | null)[]): ChartData => ({ type: 'pie', categories, series: [{ key: 's', name: 'Rev', data }], unit: 'number' });

  it('drops null pie slices instead of turning them into 0', () => {
    expect(foldPie(['A', 'B', 'C'], [5, null, 0], 'Other')).toEqual([{ name: 'A', value: 5 }, { name: 'C', value: 0 }]);
  });

  it('omits Other when every folded item is null, sums only non-null otherwise', () => {
    const cats = ['A', 'B', 'C', 'D', 'E', 'F'];
    expect(foldPie(cats, [6, 5, 4, 3, null, null], 'Other', 4)).toEqual([
      { name: 'A', value: 6 }, { name: 'B', value: 5 }, { name: 'C', value: 4 }, { name: 'D', value: 3 },
    ]);
    expect(foldPie(cats, [6, 5, 4, 3, 2, null], 'Other', 4)).toEqual([
      { name: 'A', value: 6 }, { name: 'B', value: 5 }, { name: 'C', value: 4 }, { name: 'Other', value: 5 },
    ]);
  });

  it('names the fold "Other (n)" when a real category is already called Other', () => {
    const out = foldPie(['Other', 'B', 'C', 'D', 'E', 'F'], [9, 8, 7, 3, 2, 1], 'Other', 4);
    expect(out.map((d) => d.name)).toEqual(['Other', 'B', 'C', 'Other (3)']);
    expect(out[3].value).toBe(6);
  });

  it('renders a pie with a negative value as bars, without changing any value', () => {
    const o = opt(pieOf(['A', 'B', 'C'], [10, -4, 6]));
    expect(o.series[0].type).toBe('bar');
    const values = o.series[0].data.map((d: Any) => (d !== null && typeof d === 'object' ? d.value : d));
    expect(values).toEqual([10, -4, 6]);
  });

  it('rounds negative bars at their data end (bottom, or left when horizontal)', () => {
    const v = opt(bar(['A', 'B'], [{ key: 's', name: 'P&L', data: [5, -3] }]));
    expect(v.series[0].data[0]).toBe(5);
    expect(v.series[0].data[1]).toEqual({ value: -3, itemStyle: { borderRadius: [0, 0, 4, 4] } });
    const h = opt(bar(['A very long category name', 'B'], [{ key: 's', name: 'P&L', data: [5, -3] }]));
    expect(h.series[0].data[1].itemStyle.borderRadius).toEqual([4, 0, 0, 4]);
  });

  it('marks isolated line points that sit between nulls', () => {
    const o = opt({ type: 'line', categories: ['a', 'b', 'c', 'd', 'e'], series: [{ key: 's', name: 'S', data: [1, null, 3, null, 5] }], unit: 'number' });
    const d = o.series[0].data;
    expect(o.series[0].showSymbol).toBe(true);
    expect(d[0]).toEqual({ value: 1, symbolSize: 8 });
    expect(d[1]).toBeNull();
    expect(d[2]).toEqual({ value: 3, symbolSize: 8 });
    const joined = opt({ type: 'line', categories: ['a', 'b', 'c'], series: [{ key: 's', name: 'S', data: [1, 2, 3] }], unit: 'number' });
    expect(joined.series[0].data).toEqual([1, 2, 3]);
  });

  it('keeps axis labels inside the chart area', () => {
    expect(opt(bar(['A', 'B'])).grid.containLabel).toBe(true);
    expect(opt(bar(['A very long category name that goes on', 'B'])).grid.containLabel).toBe(true);
  });
});
