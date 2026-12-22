// Approval journey of one record: planned steps (Metadata API, read as the user, or the shared store)
// matched to the reached nodes of the latest run, plus a summary of earlier runs.
// Only SELECT queries; ProcessInstanceStep.Comments is never read, and people are shown by Name only.
import { AppError } from '../src/server/types';
import { FULL_NAME_RE, type PlannedStep } from './metadataRead';
import { scrubText } from './policy';
import { checkObject, isExpired, isRefusal, SF_ID } from './setupTools';
import type { Cell, Table } from './sfTools';

export type StepStatus = 'done' | 'rejected' | 'pending' | 'removed' | 'skipped' | 'not_reached';
export type JourneyStep = {
  name: string; status: StepStatus; actors: string[]; date: string | null; waitingDays: number | null; conditional: boolean;
};
export type Journey = {
  process: string;
  status: 'Approved' | 'Rejected' | 'Pending' | 'Removed';
  plannedKnown: boolean;
  steps: JourneyStep[];
  // attempt is null when older runs exist beyond those read: a number would be wrong, so earlier runs are listed newest first unnumbered.
  earlier: { attempt: number | null; status: string; endedAt: string | null; endedStep: string | null }[];
};
export type JourneyDeps = {
  // One Salesforce request (sf CLI args), timed; the caller counts the whole journey once.
  request(args: string[]): Promise<unknown>;
  readSteps(fullName: string): Promise<PlannedStep[] | 'refused'>;
  store: { get(key: string): Promise<PlannedStep[] | null>; put(key: string, steps: PlannedStep[]): Promise<void> };
  now?: () => number;
};

type Rec = Record<string, unknown>;
type Node = { runId: string; name: string; dev: string; status: string; created: string | null; completed: string | null; actor: string | null };

const MAX_STEPS = 15;
const MAX_EARLIER = 4;
const MAX_ACTORS = 5;
const MAX_LEN = 120;
const MAX_RUNS = 1 + MAX_EARLIER;
const DAY_MS = 86_400_000;
const NOT_SUBMITTED = 'This record has not been submitted for approval.';
const PLAN_UNKNOWN = 'Planned steps not readable with your access.';
const NODE_STATUS: Record<string, StepStatus> = { Approved: 'done', Rejected: 'rejected', Pending: 'pending', Removed: 'removed' };
const STATUS_TEXT: Record<StepStatus, string> = {
  done: 'Approved', rejected: 'Rejected', pending: 'In progress', removed: 'Recalled', skipped: 'Skipped', not_reached: 'Not reached',
};

const bad = (msg: string) => new AppError('INVALID_TOOL_INPUT', msg);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? scrubText(v.trim()).slice(0, MAX_LEN) : null);
const iso = (v: unknown): string | null => (typeof v === 'string' && v ? v.slice(0, MAX_LEN) : null);
const at = (r: unknown, a: string, b: string): unknown => ((r as Rec | undefined)?.[a] as Rec | undefined)?.[b];
const runStatus = (v: unknown): Journey['status'] => (v === 'Approved' || v === 'Rejected' || v === 'Removed' ? v : 'Pending');
const inList = (ids: string[]) => ids.map((id) => `'${id}'`).join(', ');

export function createApprovalJourney(deps: JourneyDeps) {
  const now = deps.now ?? Date.now;
  const soql = async (q: string): Promise<Rec[]> => {
    const body = (await deps.request(['data', 'query', '-q', q])) as { records?: Rec[] } | null;
    return Array.isArray(body?.records) ? body.records : [];
  };

  // Planned steps: the user's own metadata read (saved for others on success), else the shared store.
  async function planned(fullName: string | null): Promise<PlannedStep[] | null> {
    if (!fullName) return null;
    let steps: PlannedStep[] | 'refused';
    try {
      steps = await deps.readSteps(fullName);
    } catch (e) {
      if (isExpired(e)) throw e;
      steps = 'refused'; // SF_UNAVAILABLE and other failures: fall back, the journey still answers
    }
    if (steps !== 'refused' && steps.length) {
      await deps.store.put(fullName, steps).catch(() => undefined);
      return steps;
    }
    const saved = await deps.store.get(fullName).catch(() => null);
    return saved?.length ? saved : null;
  }

  async function read(object: string, recordId: string) {
    const access = await soql(`SELECT Id FROM ${object} WHERE Id = '${recordId}'`);
    if (!access.length) {
      throw new AppError('NO_DATA', 'This record was not found or is not readable with your access.');
    }
    // Canonical API name ('quote' typed, 'Quote' stored); only a same-name spelling is trusted.
    const type = at(access[0], 'attributes', 'type');
    const api = typeof type === 'string' && type.toLowerCase() === object.toLowerCase() ? type : object;
    // One more than kept: a sixth run means older history exists, so attempt numbers are not known.
    const found = (await soql(
      `SELECT Id, Status, CreatedDate, CompletedDate, ProcessDefinition.Name, ProcessDefinition.DeveloperName FROM ProcessInstance WHERE TargetObjectId = '${recordId}' ORDER BY CreatedDate DESC LIMIT ${MAX_RUNS + 1}`,
    )).filter((r) => typeof r.Id === 'string' && SF_ID.test(r.Id));
    if (!found.length) throw new AppError('NO_DATA', NOT_SUBMITTED);
    const runs = found.slice(0, MAX_RUNS);
    const moreRuns = found.length > MAX_RUNS;
    const ids = runs.map((r) => r.Id as string);
    const dev = at(runs[0], 'ProcessDefinition', 'DeveloperName');
    const fullName = typeof dev === 'string' && FULL_NAME_RE.test(`${api}.${dev}`) ? `${api}.${dev}` : null;
    const pendingIds = runs.filter((r) => r.Status === 'Pending').map((r) => r.Id as string);
    // The planned steps are read alongside the node and work item queries.
    const [nodeRecs, items, plan] = await Promise.all([
      soql(`SELECT ProcessInstanceId, ProcessNodeName, ProcessNode.DeveloperName, NodeStatus, CreatedDate, CompletedDate, LastActor.Name FROM ProcessInstanceNode WHERE ProcessInstanceId IN (${inList(ids)}) ORDER BY CreatedDate`),
      pendingIds.length
        ? soql(`SELECT ProcessInstanceId, Actor.Name, CreatedDate FROM ProcessInstanceWorkitem WHERE ProcessInstanceId IN (${inList(pendingIds)})`)
        : Promise.resolve([] as Rec[]),
      planned(fullName),
    ]);
    const nodes: Node[] = nodeRecs.map((n) => ({
      runId: String(n.ProcessInstanceId),
      name: text(n.ProcessNodeName) ?? text(at(n, 'ProcessNode', 'DeveloperName')) ?? '',
      dev: text(at(n, 'ProcessNode', 'DeveloperName')) ?? '',
      status: String(n.NodeStatus ?? ''),
      created: iso(n.CreatedDate),
      completed: iso(n.CompletedDate),
      actor: text(at(n, 'LastActor', 'Name')),
    }));
    return { api, runs, moreRuns, nodes, items, plan, dev };
  }

  async function journey(object: string, recordId: string): Promise<{ table: Table; journey: Journey }> {
    checkObject(object);
    if (typeof recordId !== 'string' || !SF_ID.test(recordId)) throw bad('Invalid record id');
    let data: Awaited<ReturnType<typeof read>>;
    try {
      data = await read(object, recordId);
    } catch (e) {
      if (isExpired(e) || !isRefusal(e)) throw e;
      throw new AppError('NO_ACCESS', 'Approval information is not readable with your access');
    }
    const { api, runs, moreRuns, nodes, items, plan, dev } = data;
    const latest = runs[0];
    const latestId = latest.Id as string;
    const status = runStatus(latest.Status);

    const mine = items.filter((w) => w.ProcessInstanceId === latestId);
    const actors = mine.map((w) => text(at(w, 'Actor', 'Name'))).filter((x): x is string => !!x).slice(0, MAX_ACTORS);
    const since = mine.map((w) => Date.parse(String(w.CreatedDate))).filter(Number.isFinite);
    const waiting = since.length ? Math.max(0, Math.floor((now() - Math.min(...since)) / DAY_MS)) : null;

    // A matched step shows its planned label; an unplanned node shows its own name.
    const reached = (n: Node, conditional: boolean, name = n.name): JourneyStep => {
      // An unknown node status is shown as neutral, never as waiting for someone.
      const st = NODE_STATUS[n.status] ?? 'removed';
      return {
        name, status: st, actors: st === 'pending' ? actors : n.actor ? [n.actor] : [],
        date: n.completed ?? n.created, waitingDays: st === 'pending' ? waiting : null, conditional,
      };
    };
    const latestNodes = nodes.filter((n) => n.runId === latestId);
    const used = new Set<Node>();
    const steps: JourneyStep[] = [];
    for (const p of plan ?? []) {
      const label = text(p.label);
      const name = text(p.name);
      const free = latestNodes.filter((n) => !used.has(n));
      const n = free.find((x) => label && x.name === label) ?? free.find((x) => name && x.dev === name);
      if (n) {
        used.add(n);
        steps.push(reached(n, p.conditional, label ?? n.name));
      } else {
        steps.push({
          name: label ?? name ?? '', status: status === 'Approved' ? 'skipped' : 'not_reached',
          actors: [], date: null, waitingDays: null, conditional: p.conditional,
        });
      }
    }
    for (const n of latestNodes) if (!used.has(n)) steps.push(reached(n, false));

    // Attempt numbers only when every run was read; otherwise "Latest" and "Earlier" (newest first).
    const total = moreRuns ? null : runs.length;
    const earlier = runs.slice(1, MAX_RUNS).map((r, i) => {
      const own = nodes.filter((n) => n.runId === r.Id);
      return { attempt: total === null ? null : total - 1 - i, status: runStatus(r.Status), endedAt: iso(r.CompletedDate), endedStep: own.length ? own[own.length - 1].name : null };
    });
    const result: Journey = {
      process: text(at(latest, 'ProcessDefinition', 'Name')) ?? text(dev) ?? 'Approval',
      status, plannedKnown: !!plan, steps: steps.slice(0, MAX_STEPS), earlier,
    };

    const rows: Cell[][] = [
      ...result.steps.map((s): Cell[] => [
        total === null ? 'Latest' : String(total), s.name, STATUS_TEXT[s.status], s.actors.length ? s.actors.join(', ') : null, s.date, s.waitingDays === null ? null : String(s.waitingDays),
      ]),
      ...earlier.map((e): Cell[] => [e.attempt === null ? 'Earlier' : String(e.attempt), e.endedStep, e.status, null, e.endedAt, null]),
    ];
    // Attempt and Days waiting are text columns: the text may name them without tripping the number check.
    const table: Table = {
      title: `Approval: ${result.process}`,
      object: api,
      columns: [
        { field: 'Attempt', label: 'Attempt', type: 'string' },
        { field: 'Step', label: 'Step', type: 'string' },
        { field: 'Status', label: 'Status', type: 'string' },
        { field: 'Approver', label: 'Approver', type: 'string' },
        { field: 'Date', label: 'Date', type: 'datetime' },
        { field: 'Days waiting', label: 'Days waiting', type: 'string' },
      ],
      rows,
      truncated: steps.length > MAX_STEPS || moreRuns,
      kind: 'journey',
      ...(plan ? {} : { note: PLAN_UNKNOWN }),
    };
    return { table, journey: result };
  }

  return { journey };
}
