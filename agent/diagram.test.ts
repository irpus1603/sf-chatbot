import { describe, expect, it } from 'vitest';
import { buildDiagram } from './diagram';
import type { Table } from './sfTools';

const COLS = ['Direction', 'Field', 'Related object', 'Relationship', 'Relationship name'].map((l) => ({ field: l, label: l, type: 'string' }));
const map = (object: string, rows: string[][], over: Partial<Table> = {}): Table =>
  ({ title: `${object} relationships`, object, columns: COLS, rows, truncated: false, kind: 'object_map', ...over });
const plain: Table = { title: 'Order', object: 'Order', columns: [{ field: 'Id', label: 'Id', type: 'id' }], rows: [['801']], truncated: false };

describe('buildDiagram', () => {
  it('puts the center first and directs edges by Direction, labelled by field', () => {
    const d = buildDiagram([map('Quote', [
      ['outgoing', 'AccountId', 'Account', 'lookup', 'Account'],
      ['incoming', 'QuoteId', 'QuoteLineItem', 'master-detail', 'QuoteLineItems'],
    ])]);
    expect(d!.nodes.map((n) => n.id)).toEqual(['Quote', 'Account', 'QuoteLineItem']);
    expect(d!.nodes.filter((n) => n.center).map((n) => n.id)).toEqual(['Quote']);
    expect(d!.edges).toEqual([
      { from: 'Quote', to: 'Account', label: 'AccountId', kind: 'lookup' },
      { from: 'QuoteLineItem', to: 'Quote', label: 'QuoteId', kind: 'master-detail' },
    ]);
  });

  it('dedupes edges and nodes; several centers come first', () => {
    const d = buildDiagram([
      map('Quote', [['outgoing', 'AccountId', 'Account', 'lookup', 'a'], ['outgoing', 'AccountId', 'Account', 'lookup', 'a']]),
      map('Order', [['outgoing', 'AccountId', 'Account', 'lookup', 'a']]),
    ]);
    expect(d!.nodes.map((n) => n.id)).toEqual(['Quote', 'Order', 'Account']);
    expect(d!.edges).toHaveLength(2);
  });

  it('ignores other tables and returns null when there are no links', () => {
    expect(buildDiagram([plain])).toBeNull();
    expect(buildDiagram([map('Quote', [])])).toBeNull();
    expect(buildDiagram([])).toBeNull();
  });

  it('caps at 30 nodes and drops edges to dropped nodes', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ['outgoing', `F${i}`, `Obj${i}`, 'lookup', `r${i}`]);
    const d = buildDiagram([map('Quote', rows)])!;
    expect(d.nodes).toHaveLength(30);
    expect(d.edges).toHaveLength(29);
    const ids = new Set(d.nodes.map((n) => n.id));
    expect(d.edges.every((e) => ids.has(e.from) && ids.has(e.to))).toBe(true);
  });

  it('reads columns by label, not position', () => {
    const cols = [...COLS].reverse();
    const d = buildDiagram([map('Quote', [['r', 'master-detail', 'Account', 'AccountId', 'outgoing']], { columns: cols })])!;
    expect(d.edges).toEqual([{ from: 'Quote', to: 'Account', label: 'AccountId', kind: 'master-detail' }]);
  });

  it('caps edges at 200 after filtering (M1)', () => {
    const maps = Array.from({ length: 10 }, (_, m) => map(`Obj${m}`, Array.from({ length: 30 }, (_, i) => ['outgoing', `F${m}_${i}`, `Obj${(m + 1 + (i % 9)) % 10}`, 'lookup', `r${i}`])));
    const d = buildDiagram(maps)!;
    expect(d.nodes).toHaveLength(10);
    expect(d.edges).toHaveLength(200);
  });
});
