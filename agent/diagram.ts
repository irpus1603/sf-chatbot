// Builds the relationship diagram from object_map tables. Pure: no Salesforce calls.
import type { Table } from './sfTools';

export type Diagram = {
  nodes: { id: string; label: string; center?: true }[];
  edges: { from: string; to: string; label: string; kind: 'lookup' | 'master-detail' }[];
};

export const MAX_DIAGRAM_NODES = 30;
// Matches the chatbot's agentClient limit, so a large map is never rejected there.
export const MAX_DIAGRAM_EDGES = 200;

export function buildDiagram(tables: Table[]): Diagram | null {
  const maps = tables.filter((t) => t.kind === 'object_map');
  const nodeIds: string[] = [];
  const addNode = (id: string) => { if (!nodeIds.includes(id)) nodeIds.push(id); };
  for (const t of maps) addNode(t.object);
  const centers = new Set(maps.map((t) => t.object));

  const edges: Diagram['edges'] = [];
  const seen = new Set<string>();
  for (const t of maps) {
    const col = (label: string) => t.columns.findIndex((c) => c.label === label || c.field === label);
    const [iDir, iField, iRel, iKind] = ['Direction', 'Field', 'Related object', 'Relationship'].map(col);
    if ([iDir, iField, iRel, iKind].some((i) => i < 0)) continue;
    for (const row of t.rows) {
      const dir = row[iDir], field = row[iField], related = row[iRel], kind = row[iKind];
      if (typeof field !== 'string' || typeof related !== 'string' || !related || (dir !== 'outgoing' && dir !== 'incoming')) continue;
      const edge = {
        from: dir === 'outgoing' ? t.object : related,
        to: dir === 'outgoing' ? related : t.object,
        label: field,
        kind: kind === 'master-detail' ? 'master-detail' as const : 'lookup' as const,
      };
      const key = `${edge.from}\u0000${edge.to}\u0000${edge.label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push(edge);
      addNode(edge.from);
      addNode(edge.to);
    }
  }
  if (!edges.length) return null;
  const kept = new Set(nodeIds.slice(0, MAX_DIAGRAM_NODES));
  return {
    nodes: [...kept].map((id) => (centers.has(id) ? { id, label: id, center: true as const } : { id, label: id })),
    edges: edges.filter((e) => kept.has(e.from) && kept.has(e.to)).slice(0, MAX_DIAGRAM_EDGES),
  };
}
