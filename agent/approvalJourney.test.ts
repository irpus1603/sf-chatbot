import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/server/types';
import { createApprovalJourney } from './approvalJourney';
import type { PlannedStep } from './metadataRead';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-22T12:00:00Z');
const QID = '0Q0000000000001';
const R1 = '04g000000000001';
const R2 = '04g000000000002';

type Rec = Record<string, unknown>;
const run = (Id: string, Status: string, CreatedDate: string, CompletedDate: string | null = null): Rec => ({
  Id, Status, CreatedDate, CompletedDate,
  ProcessDefinition: { Name: 'Quote Approval', DeveloperName: 'Quote_Approval' },
});
const node = (pi: string, name: string, dev: string, status: string, created: string, completed: string | null = null, actor = 'Boss'): Rec => ({
  ProcessInstanceId: pi, ProcessNodeName: name, ProcessNode: { DeveloperName: dev }, NodeStatus: status,
  CreatedDate: created, CompletedDate: completed, LastActor: { Name: actor },
});
const item = (pi: string, name: string, created: string): Rec => ({ ProcessInstanceId: pi, Actor: { Name: name }, CreatedDate: created });

const plan = (...s: [string, string, boolean?][]): PlannedStep[] => s.map(([name, label, c]) => ({ name, label, conditional: !!c }));
const PLAN = plan(['Step_A', 'A'], ['Step_B', 'B', true], ['Step_C', 'C'], ['Step_D', 'D']);

function setup(o: {
  access?: Rec[]; runs?: Rec[]; nodes?: Rec[]; items?: Rec[];
  steps?: PlannedStep[] | 'refused' | Error; stored?: PlannedStep[] | null;
} = {}) {
  const log: string[] = [];
  const request = vi.fn(async (args: string[]) => {
    const q = args[3];
    log.push(q);
    if (q.includes('FROM ProcessInstanceWorkitem')) return { records: o.items ?? [] };
    if (q.includes('FROM ProcessInstanceNode')) return { records: o.nodes ?? [] };
    if (q.includes('FROM ProcessInstance ')) return { records: o.runs ?? [] };
    return { records: o.access ?? [{ attributes: { type: 'Quote' }, Id: QID }] };
  });
  const readSteps = vi.fn(async (_fullName: string) => {
    const s = o.steps ?? PLAN;
    if (s instanceof Error) throw s;
    return s;
  });
  const store = { get: vi.fn(async (_k: string) => o.stored ?? null), put: vi.fn(async (_k: string, _s: PlannedStep[]) => {}) };
  const j = createApprovalJourney({ request, readSteps, store, now: () => NOW });
  return { j, log, request, readSteps, store };
}

const pendingCase = () => ({
  runs: [run(R1, 'Pending', '2026-12-10T00:00:00Z')],
  nodes: [
    node(R1, 'A', 'Step_A', 'Approved', '2026-12-10T00:00:00Z', '2026-12-12T00:00:00Z', 'Manager One'),
    node(R1, 'B', 'Step_B', 'Pending', '2026-12-16T00:00:00Z'),
  ],
  items: [item(R1, 'Approver X', '2026-12-16T06:00:00Z'), item(R1, 'Approver Y', '2026-12-16T06:00:00Z')],
});

describe('approval journey', () => {
  it('pending run: done, pending with actors and waiting days, then not reached', async () => {
    const { j, readSteps, store } = setup(pendingCase());
    const { journey, table } = await j.journey('Quote', QID);
    expect(readSteps).toHaveBeenCalledWith('Quote.Quote_Approval');
    expect(store.put).toHaveBeenCalledWith('Quote.Quote_Approval', PLAN);
    expect(journey).toMatchObject({ process: 'Quote Approval', status: 'Pending', plannedKnown: true, earlier: [] });
    expect(journey.steps).toEqual([
      { name: 'A', status: 'done', actors: ['Manager One'], date: '2026-12-12T00:00:00Z', waitingDays: null, conditional: false },
      { name: 'B', status: 'pending', actors: ['Approver X', 'Approver Y'], date: '2026-12-16T00:00:00Z', waitingDays: 6, conditional: true },
      { name: 'C', status: 'not_reached', actors: [], date: null, waitingDays: null, conditional: false },
      { name: 'D', status: 'not_reached', actors: [], date: null, waitingDays: null, conditional: false },
    ]);
    expect(table.kind).toBe('journey');
    expect(table.object).toBe('Quote');
    expect(table.columns.map((c) => c.label)).toEqual(['Attempt', 'Step', 'Status', 'Approver', 'Date', 'Days waiting']);
    expect(table.rows).toHaveLength(4);
    expect(table.rows[1]).toEqual(['1', 'B', 'In progress', 'Approver X, Approver Y', '2026-12-16T00:00:00Z', '6']);
    expect(table.note).toBeUndefined();
  });

  it('approved run: a step never reached is skipped', async () => {
    const { j } = setup({
      runs: [run(R1, 'Approved', '2026-12-10T00:00:00Z', '2026-12-14T00:00:00Z')],
      nodes: [
        node(R1, 'A', 'Step_A', 'Approved', '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z'),
        node(R1, 'B', 'Step_B', 'Approved', '2026-12-11T00:00:00Z', '2026-12-12T00:00:00Z'),
        node(R1, 'D', 'Step_D', 'Approved', '2026-12-12T00:00:00Z', '2026-12-14T00:00:00Z'),
      ],
    });
    const { journey } = await j.journey('Quote', QID);
    expect(journey.status).toBe('Approved');
    expect(journey.steps.map((s) => [s.name, s.status])).toEqual([['A', 'done'], ['B', 'done'], ['C', 'skipped'], ['D', 'done']]);
  });

  it('rejected run then a pending resubmission: earlier attempt, latest drawn', async () => {
    const { j, log } = setup({
      runs: [run(R2, 'Pending', '2026-12-18T00:00:00Z'), run(R1, 'Rejected', '2026-12-01T00:00:00Z', '2026-12-03T00:00:00Z')],
      nodes: [
        node(R1, 'A', 'Step_A', 'Approved', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z'),
        node(R1, 'B', 'Step_B', 'Rejected', '2026-12-02T00:00:00Z', '2026-12-03T00:00:00Z'),
        node(R2, 'A', 'Step_A', 'Pending', '2026-12-18T00:00:00Z'),
      ],
      items: [item(R2, 'Approver X', '2026-12-18T00:00:00Z')],
    });
    const { journey, table } = await j.journey('Quote', QID);
    expect(journey.earlier).toEqual([{ attempt: 1, status: 'Rejected', endedAt: '2026-12-03T00:00:00Z', endedStep: 'B' }]);
    expect(journey.steps.map((s) => s.status)).toEqual(['pending', 'not_reached', 'not_reached', 'not_reached']);
    expect(journey.steps[0]).toMatchObject({ actors: ['Approver X'], waitingDays: 4 });
    expect(table.rows).toHaveLength(5);
    expect(table.rows[0][0]).toBe('2');
    expect(table.rows[4]).toEqual(['1', 'B', 'Rejected', null, '2026-12-03T00:00:00Z', null]);
    expect(log[2]).toContain(`IN ('${R2}', '${R1}')`);
  });

  it('five runs: the full history is known, attempts are numbered 5 to 1', async () => {
    const ids = [5, 4, 3, 2, 1].map((n) => `04g00000000000${n}`);
    const { j, log } = setup({
      runs: ids.map((id, i) => run(id, i === 0 ? 'Pending' : 'Rejected', `2026-12-1${5 - i}T00:00:00Z`, i === 0 ? null : `2026-12-1${5 - i}T01:00:00Z`)),
    });
    const { journey, table } = await j.journey('Quote', QID);
    expect(journey.earlier.map((e) => e.attempt)).toEqual([4, 3, 2, 1]);
    expect(table.rows[0][0]).toBe('5');
    expect(table.rows.slice(-4).map((r) => r[0])).toEqual(['4', '3', '2', '1']);
    expect(table.truncated).toBe(false);
    expect(log[2]).toContain(`IN (${ids.map((x) => `'${x}'`).join(', ')})`);
  });

  it('six runs back: keeps 5, truncated, and states no attempt number', async () => {
    const ids = [6, 5, 4, 3, 2, 1].map((n) => `04g00000000000${n}`);
    const { j, log } = setup({
      runs: ids.map((id, i) => run(id, i === 0 ? 'Pending' : 'Rejected', `2026-12-1${6 - i}T00:00:00Z`, i === 0 ? null : `2026-12-1${6 - i}T01:00:00Z`)),
    });
    const { journey, table } = await j.journey('Quote', QID);
    expect(journey.earlier).toHaveLength(4);
    expect(journey.earlier.map((e) => e.attempt)).toEqual([null, null, null, null]);
    expect(table.truncated).toBe(true);
    expect(table.rows[0][0]).toBe('Latest');
    expect(table.rows.slice(-4).map((r) => r[0])).toEqual(['Earlier', 'Earlier', 'Earlier', 'Earlier']);
    expect(log[2]).not.toContain(ids[5]);
  });

  it('uses the canonical object name from the access row for the store key, fullName and table', async () => {
    const { j, readSteps, store, log } = setup(pendingCase());
    const { table } = await j.journey('quote', QID);
    expect(log[0]).toBe(`SELECT Id FROM quote WHERE Id = '${QID}'`);
    expect(readSteps).toHaveBeenCalledWith('Quote.Quote_Approval');
    expect(store.put).toHaveBeenCalledWith('Quote.Quote_Approval', PLAN);
    expect(table.object).toBe('Quote');
  });

  it('falls back to the typed object when the access row has no type', async () => {
    const { j, readSteps } = setup({ ...pendingCase(), access: [{ Id: QID }] });
    await j.journey('Quote', QID);
    expect(readSteps).toHaveBeenCalledWith('Quote.Quote_Approval');
  });

  it('an unknown NodeStatus is shown as removed, never as pending', async () => {
    const { j } = setup({
      ...pendingCase(),
      steps: 'refused',
      nodes: [node(R1, 'A', 'Step_A', 'Fault', '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z', 'Manager One')],
    });
    const { journey, table } = await j.journey('Quote', QID);
    expect(journey.steps[0]).toMatchObject({ status: 'removed', actors: ['Manager One'], waitingDays: null });
    expect(table.rows[0][2]).toBe('Recalled');
  });

  it('dates over 120 characters are cut', async () => {
    const { j } = setup({ ...pendingCase(), steps: 'refused', nodes: [node(R1, 'A', 'Step_A', 'Approved', 'D'.repeat(300), 'E'.repeat(300))] });
    const { journey } = await j.journey('Quote', QID);
    expect(journey.steps[0].date).toHaveLength(120);
  });

  it('reads the planned steps in parallel with the node and work item queries', async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const s = setup(pendingCase());
    const base = s.request.getMockImplementation()!;
    s.request.mockImplementation(async (args: string[]) => {
      const out = await base(args);
      if (args[3].includes('FROM ProcessInstanceNode')) { order.push('nodes-start'); await gate; order.push('nodes-end'); }
      return out;
    });
    s.readSteps.mockImplementation(async () => { order.push('steps'); release(); return PLAN; });
    const { journey } = await s.j.journey('Quote', QID);
    // Sequential reading would wait forever: the node query only ends once the steps read has started.
    expect(order.indexOf('steps')).toBeLessThan(order.indexOf('nodes-end'));
    expect(journey.steps).toHaveLength(4);
  });

  it('refused steps with no stored order: reached steps in time order and the note', async () => {
    const { j, store } = setup({ ...pendingCase(), steps: 'refused', stored: null });
    const { journey, table } = await j.journey('Quote', QID);
    expect(store.get).toHaveBeenCalledWith('Quote.Quote_Approval');
    expect(store.put).not.toHaveBeenCalled();
    expect(journey.plannedKnown).toBe(false);
    expect(journey.steps.map((s) => [s.name, s.status, s.conditional])).toEqual([['A', 'done', false], ['B', 'pending', false]]);
    expect(table.note).toBe('Planned steps not readable with your access.');
  });

  it('refused steps with a fresh stored order: the full order', async () => {
    const { j } = setup({ ...pendingCase(), steps: 'refused', stored: PLAN });
    const { journey, table } = await j.journey('Quote', QID);
    expect(journey.plannedKnown).toBe(true);
    expect(journey.steps.map((s) => s.name)).toEqual(['A', 'B', 'C', 'D']);
    expect(table.note).toBeUndefined();
  });

  it('readSteps failing with SF_UNAVAILABLE is treated like refused', async () => {
    const { j, store } = setup({ ...pendingCase(), steps: new AppError('SF_UNAVAILABLE', 'x'), stored: PLAN });
    const { journey } = await j.journey('Quote', QID);
    expect(store.get).toHaveBeenCalled();
    expect(journey.steps).toHaveLength(4);
  });

  it('readSteps SESSION_EXPIRED is rethrown', async () => {
    const { j } = setup({ ...pendingCase(), steps: new AppError('SESSION_EXPIRED', 'x') });
    await expect(j.journey('Quote', QID)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });

  it('a duplicate label never assigns one node twice', async () => {
    const { j } = setup({
      runs: [run(R1, 'Pending', '2026-12-10T00:00:00Z')],
      nodes: [node(R1, 'Review', 'Review_1', 'Pending', '2026-12-10T00:00:00Z')],
      steps: plan(['Review_1', 'Review'], ['Review_2', 'Review']),
    });
    const { journey } = await j.journey('Quote', QID);
    expect(journey.steps.map((s) => [s.name, s.status])).toEqual([['Review', 'pending'], ['Review', 'not_reached']]);
  });

  it('matches by developer name when the label differs', async () => {
    const { j } = setup({
      runs: [run(R1, 'Pending', '2026-12-10T00:00:00Z')],
      nodes: [node(R1, 'Renamed', 'Step_A', 'Pending', '2026-12-10T00:00:00Z')],
    });
    const { journey } = await j.journey('Quote', QID);
    expect(journey.steps.map((s) => [s.name, s.status])).toEqual([['A', 'pending'], ['B', 'not_reached'], ['C', 'not_reached'], ['D', 'not_reached']]);
  });

  it('a reached node missing from the plan is appended', async () => {
    const { j } = setup({
      runs: [run(R1, 'Pending', '2026-12-10T00:00:00Z')],
      nodes: [
        node(R1, 'A', 'Step_A', 'Approved', '2026-12-10T00:00:00Z', '2026-12-11T00:00:00Z'),
        node(R1, 'Old step', 'Old_Step', 'Approved', '2026-12-11T00:00:00Z', '2026-12-12T00:00:00Z'),
      ],
    });
    const { journey } = await j.journey('Quote', QID);
    expect(journey.steps.map((s) => [s.name, s.status])).toEqual([
      ['A', 'done'], ['B', 'not_reached'], ['C', 'not_reached'], ['D', 'not_reached'], ['Old step', 'done'],
    ]);
  });

  it('a record the user cannot read gives NO_DATA before any ProcessInstance query', async () => {
    const { j, log } = setup({ access: [] });
    await expect(j.journey('Quote', QID)).rejects.toMatchObject({ code: 'NO_DATA' });
    expect(log).toEqual([`SELECT Id FROM Quote WHERE Id = '${QID}'`]);
  });

  it('no runs gives NO_DATA with the message', async () => {
    const { j } = setup({ runs: [] });
    await expect(j.journey('Quote', QID)).rejects.toMatchObject({ code: 'NO_DATA', message: 'This record has not been submitted for approval.' });
  });

  it('a blocked object or bad id is refused with no request', async () => {
    const { j, request, readSteps } = setup();
    await expect(j.journey('Contact', QID)).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    await expect(j.journey('Quote', 'bad id!')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    await expect(j.journey("Quote' OR", QID)).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(request).not.toHaveBeenCalled();
    expect(readSteps).not.toHaveBeenCalled();
  });

  it('runs the queries in order and never selects Comments', async () => {
    const { j, log } = setup(pendingCase());
    await j.journey('Quote', QID);
    expect(log.map((q) => /FROM (\w+)/.exec(q)![1])).toEqual(['Quote', 'ProcessInstance', 'ProcessInstanceNode', 'ProcessInstanceWorkitem']);
    expect(log[1]).toBe(
      `SELECT Id, Status, CreatedDate, CompletedDate, ProcessDefinition.Name, ProcessDefinition.DeveloperName FROM ProcessInstance WHERE TargetObjectId = '${QID}' ORDER BY CreatedDate DESC LIMIT 6`,
    );
    for (const q of log) expect(q).not.toMatch(/Comments/i);
  });

  it('names over 120 characters are cut, actors are capped at 5', async () => {
    const long = 'N'.repeat(200);
    const c = pendingCase();
    const { j } = setup({
      ...c,
      steps: 'refused',
      nodes: [node(R1, long, 'Step_A', 'Approved', '2026-12-10T00:00:00Z', null, long), c.nodes[1]],
      items: Array.from({ length: 7 }, (_, i) => item(R1, `Approver ${i}`, '2026-12-16T06:00:00Z')),
    });
    const { journey } = await j.journey('Quote', QID);
    expect(journey.steps[0].name).toHaveLength(120);
    expect(journey.steps[0].actors[0]).toHaveLength(120);
    expect(journey.steps[1].actors).toHaveLength(5);
  });

  it('a coded Salesforce rejection on approval queries gives NO_ACCESS; SESSION_EXPIRED is rethrown', async () => {
    const reject = (code: string) => {
      const r = setup(pendingCase());
      r.request.mockImplementation(async (args: string[]) => {
        if (args[3].includes('FROM ProcessInstance')) throw new AppError('SF_UNAVAILABLE', 'x', { code });
        return { records: [{ Id: QID }] };
      });
      return r.j;
    };
    await expect(reject('INVALID_TYPE').journey('Quote', QID)).rejects.toMatchObject({ code: 'NO_ACCESS' });
    const s = setup(pendingCase());
    s.request.mockRejectedValue(new AppError('SESSION_EXPIRED', 'x'));
    await expect(s.j.journey('Quote', QID)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });
});
