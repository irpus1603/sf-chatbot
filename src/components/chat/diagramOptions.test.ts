import { describe, expect, it } from 'vitest';
import { buildDiagramOption } from './diagramOptions';
import type { ChartTheme } from './chartOptions';
import type { Diagram } from '@/server/answer/compose';

const theme: ChartTheme = {
  palette: ['#3364f6', '#e8833a'], ink: '#3e4350', muted: '#565c6a', hair: 'rgb(22 26 40 / 0.1)', surface: '#ffffff', tooltipBg: '#fff',
};
const diagram: Diagram = {
  nodes: [{ id: 'Quote', label: 'Quote', center: true }, { id: 'Account', label: 'Account' }, { id: 'QuoteLineItem', label: 'QuoteLineItem' }],
  edges: [
    { from: 'Quote', to: 'Account', label: 'AccountId', kind: 'lookup' },
    { from: 'QuoteLineItem', to: 'Quote', label: 'QuoteId', kind: 'master-detail' },
  ],
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const build = (d = diagram, reducedMotion = false): any => buildDiagramOption(d, { theme, reducedMotion });

describe('buildDiagramOption', () => {
  it('draws a force graph with roam, drag, arrows and node labels', () => {
    const s = build().series[0];
    expect(s.type).toBe('graph');
    expect(s.layout).toBe('force');
    expect(s.force).toMatchObject({ repulsion: 220, edgeLength: 140 });
    expect(s.roam).toBe(true);
    expect(s.draggable).toBe(true);
    expect(s.edgeSymbol).toEqual(['none', 'arrow']);
    expect(s.label.show).toBe(true);
  });

  it('master-detail edges are solid and 2 wide, lookups dashed and 1 wide, labelled by field on hover only', () => {
    const s = build().series[0];
    expect(s.data).toHaveLength(3);
    expect(s.links[0]).toMatchObject({ source: 'Quote', target: 'Account', value: 'AccountId', lineStyle: { type: 'dashed', width: 1 } });
    expect(s.links[1]).toMatchObject({ source: 'QuoteLineItem', target: 'Quote', value: 'QuoteId', lineStyle: { type: 'solid', width: 2 } });
    expect(s.edgeLabel.show).toBe(false);
    expect(s.emphasis.edgeLabel.show).toBe(true);
  });

  it('colours the centre with palette[0] and the others with the muted surface', () => {
    const s = build().series[0];
    expect(s.data[0].itemStyle.color).toBe('#3364f6');
    expect(s.data[1].itemStyle.color).not.toBe('#3364f6');
    expect(s.data[1].itemStyle.color).toBe(theme.hair);
  });

  it('escapes HTML in the tooltip and respects reduced motion', () => {
    const o = build({ nodes: [{ id: 'A', label: '<b>A</b>' }, { id: 'B', label: 'B' }], edges: [{ from: 'A', to: 'B', label: '<i>F</i>', kind: 'lookup' }] }, true);
    const html: string = o.tooltip.formatter({ dataType: 'edge', data: { source: 'A', target: 'B', value: '<i>F</i>' } });
    expect(html).not.toContain('<i>');
    expect(html).toContain('&lt;i&gt;F&lt;/i&gt;');
    expect(o.animation).toBe(false);
  });
});
