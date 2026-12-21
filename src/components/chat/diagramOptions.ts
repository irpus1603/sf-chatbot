/* Builds the ECharts option for the relationship diagram. Pure (no DOM, no echarts import), so
   it is unit-tested on its own. Object and field names come from Salesforce metadata: they reach
   HTML only through escapeHtml (tooltip) or as canvas text (labels). */
import type { Diagram } from '@/server/answer/compose';
import { escapeHtml, type ChartTheme } from './chartOptions';

type Option = Record<string, unknown>;
export type DiagramContext = { theme: ChartTheme; reducedMotion: boolean };

type TipParam = { dataType?: string; name?: string; data?: { source?: string; target?: string; value?: string; name?: string } };

export function buildDiagramOption(diagram: Diagram, ctx: DiagramContext): Option {
  const { theme, reducedMotion } = ctx;
  const textStyle = { fontFamily: 'inherit', fontSize: 12, color: theme.ink };
  const centerColor = theme.palette[0] ?? '';
  const otherColor = theme.hair;

  const data = diagram.nodes.map((n) => ({
    id: n.id,
    name: n.id,
    value: n.label,
    symbolSize: n.center ? 46 : 32,
    itemStyle: { color: n.center ? centerColor : otherColor, borderColor: theme.surface, borderWidth: 2 },
    label: { fontWeight: n.center ? 'bold' : 'normal' },
  }));
  const links = diagram.edges.map((e) => ({
    source: e.from,
    target: e.to,
    value: e.label,
    lineStyle: e.kind === 'master-detail'
      ? { type: 'solid', width: 2, color: theme.muted || undefined, curveness: 0.1 }
      : { type: 'dashed', width: 1, color: theme.muted || undefined, curveness: 0.1 },
  }));

  return {
    backgroundColor: 'transparent',
    textStyle,
    aria: { enabled: true, decal: { show: false } },
    animation: !reducedMotion,
    animationDuration: 400,
    tooltip: {
      confine: true,
      backgroundColor: theme.tooltipBg,
      borderColor: theme.hair,
      borderWidth: 1,
      padding: [8, 12],
      textStyle: { ...textStyle, fontSize: 12.5 },
      extraCssText: 'border-radius:10px;box-shadow:0 8px 24px rgba(20,24,44,0.14);backdrop-filter:blur(16px);',
      formatter: (p: TipParam) => p.dataType === 'edge'
        ? `<b>${escapeHtml(String(p.data?.value ?? ''))}</b><br/>${escapeHtml(String(p.data?.source ?? ''))} → ${escapeHtml(String(p.data?.target ?? ''))}`
        : `<b>${escapeHtml(String(p.data?.value ?? p.name ?? ''))}</b>`,
    },
    series: [{
      type: 'graph',
      layout: 'force',
      force: { repulsion: 220, edgeLength: 140, gravity: 0.08 },
      roam: true,
      draggable: true,
      data,
      links,
      edgeSymbol: ['none', 'arrow'],
      edgeSymbolSize: 8,
      label: { show: true, position: 'bottom', color: theme.ink, fontSize: 12 },
      edgeLabel: { show: false, color: theme.ink, fontSize: 11, formatter: (p: TipParam) => String(p.data?.value ?? '') },
      emphasis: { focus: 'adjacency', edgeLabel: { show: true }, lineStyle: { width: 3 } },
      lineStyle: { opacity: 0.85 },
    }],
  };
}
