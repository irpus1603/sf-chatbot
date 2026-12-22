import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import type { Answer } from '@/server/answer/compose';
import { appendTurn, createChat, deleteChat, getChat, listChats, renameChat, toContext, type StoredTurn } from './store';

const { logInfo } = vi.hoisted(() => ({ logInfo: vi.fn() }));
vi.mock('@/server/log', () => ({ log: { info: logInfo } }));

let dir: string;
let cfg: Config;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hist-'));
  cfg = { dataDir: dir, tokenKey: randomBytes(32) } as Config;
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const turn = (q: string, at = 1, answer?: Answer): StoredTurn => ({ question: q, at, ...(answer ? { answer } : {}) });
const answer = {
  text: 'ANSWERTEXT', headline: { label: 'h', value: 1, formatted: '1' }, chart: null, table: { columns: [], rows: [] },
  sources: [{ reportId: 'r', reportName: 'Pipeline', url: 'u', period: 'Q1', filters: ['Stage = Won'], fetchedAt: 'x' }],
  records: [{ ref: 'q1', title: 'Acme deal', columns: [], rows: [] }], followUps: [], notes: [],
} as Answer;

async function allFiles(): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p); else out.push(p);
    }
  };
  await walk(path.join(dir, 'history'));
  return out;
}

describe('history store', () => {
  it('create then list; get returns turns', async () => {
    const c = await createChat(cfg, 'u1', '  What is pipeline?  ', 1000);
    expect(c.title).toBe('What is pipeline?');
    expect(await listChats(cfg, 'u1', 1000)).toEqual([c]);
    await appendTurn(cfg, 'u1', c.id, turn('q1', 2000, answer));
    const g = await getChat(cfg, 'u1', c.id);
    expect(g?.turns).toHaveLength(1);
    expect(g?.summary.updatedAt).toBe(2000);
    await deleteChat(cfg, 'u1', c.id);
    expect(await listChats(cfg, 'u1')).toEqual([]);
    expect(await getChat(cfg, 'u1', c.id)).toBeNull();
  });

  it('keeps the analysis add-on with the answer', async () => {
    const c = await createChat(cfg, 'u1', 'q', 1000);
    const withAnalysis = { ...answer, analysis: { insights: ['Cloud leads.'], worthChecking: 'Check Voice.' } } as Answer;
    await appendTurn(cfg, 'u1', c.id, turn('q1', 2000, withAnalysis));
    expect((await getChat(cfg, 'u1', c.id))?.turns[0].answer?.analysis).toEqual({ insights: ['Cloud leads.'], worthChecking: 'Check Voice.' });
  });

  it('files are sealed', async () => {
    const c = await createChat(cfg, 'u1', 'SECRETQUESTION');
    await appendTurn(cfg, 'u1', c.id, turn('SECRETQUESTION', 5, answer));
    const files = await allFiles();
    expect(files).toHaveLength(2);
    for (const f of files) {
      const raw = await fs.readFile(f, 'utf8');
      expect(raw).not.toContain('SECRETQUESTION');
      expect(raw).not.toContain('ANSWERTEXT');
    }
  });

  it('51st chat drops the oldest', async () => {
    const first = await createChat(cfg, 'u1', 'c0', 1);
    for (let i = 1; i <= 50; i++) await createChat(cfg, 'u1', `c${i}`, 1 + i);
    const list = await listChats(cfg, 'u1', 100);
    expect(list).toHaveLength(50);
    expect(list.some((c) => c.id === first.id)).toBe(false);
    expect(await getChat(cfg, 'u1', first.id)).toBeNull();
    expect(await allFiles()).toHaveLength(51);
  });

  it('31st turn is FULL; unknown id is NOT_FOUND', async () => {
    const c = await createChat(cfg, 'u1', 'q');
    for (let i = 0; i < 30; i++) await appendTurn(cfg, 'u1', c.id, turn(`q${i}`, i));
    await expect(appendTurn(cfg, 'u1', c.id, turn('x'))).rejects.toThrow('FULL');
    await expect(appendTurn(cfg, 'u1', randomBytes(16).toString('base64url'), turn('x'))).rejects.toThrow('NOT_FOUND');
    await expect(appendTurn(cfg, 'u1', '../x', turn('x'))).rejects.toThrow('NOT_FOUND');
  });

  it('chats older than 90 days disappear from listChats', async () => {
    const day = 24 * 3600 * 1000;
    const old = await createChat(cfg, 'u1', 'old', 0);
    const fresh = await createChat(cfg, 'u1', 'fresh', 50 * day);
    expect((await listChats(cfg, 'u1', 91 * day)).map((c) => c.id)).toEqual([fresh.id]);
    expect(await getChat(cfg, 'u1', old.id)).toBeNull();
  });

  it('isolates users and rejects malformed ids', async () => {
    const c = await createChat(cfg, 'userA', 'q');
    expect(await getChat(cfg, 'userB', c.id)).toBeNull();
    expect(await getChat(cfg, 'userA', '../x')).toBeNull();
    await expect(renameChat(cfg, 'userB', c.id, 'z')).rejects.toThrow('NOT_FOUND');
  });

  it('user B with their own chat still cannot read, rename or append to user A', async () => {
    const a = await createChat(cfg, 'userA', 'secret');
    const b = await createChat(cfg, 'userB', 'mine');
    expect(await getChat(cfg, 'userB', a.id)).toBeNull();
    expect(await getChat(cfg, 'userB', b.id)).not.toBeNull();
    await expect(appendTurn(cfg, 'userB', a.id, turn('x'))).rejects.toThrow('NOT_FOUND');
    expect((await getChat(cfg, 'userA', a.id))?.turns).toEqual([]);
  });

  it('an append racing a delete does not recreate the chat file', async () => {
    const c = await createChat(cfg, 'u1', 'q');
    // The delete lands right after the append's index check passed.
    const orig = fs.readFile.bind(fs);
    const spy = vi.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
      const out = await orig(...args);
      if (String(args[0]).endsWith('index.json')) {
        spy.mockRestore();
        await deleteChat(cfg, 'u1', c.id);
      }
      return out;
    });
    await expect(appendTurn(cfg, 'u1', c.id, turn('late'))).rejects.toThrow('NOT_FOUND');
    expect(await allFiles()).toEqual([expect.stringMatching(/index\.json$/)]);
  });

  it('logs history_unseal_failed (event only) when a file cannot be opened', async () => {
    const c = await createChat(cfg, 'u1', 'secret title');
    logInfo.mockClear();
    const other = { dataDir: dir, tokenKey: randomBytes(32) } as Config;
    expect(await listChats(other, 'u1')).toEqual([]);
    expect(logInfo).toHaveBeenCalledWith({ event: 'history_unseal_failed' });
    void c;
  });

  it('createChat leaves no orphan file when the index update fails', async () => {
    await createChat(cfg, 'u1', 'first');
    const other = { dataDir: dir, tokenKey: randomBytes(32) } as Config; // cannot open the existing index
    await expect(createChat(other, 'u1', 'second')).rejects.toThrow();
    expect(await allFiles()).toHaveLength(2); // index + the first chat only
  });

  it('rename trims to 80', async () => {
    const c = await createChat(cfg, 'u1', 'q');
    await renameChat(cfg, 'u1', c.id, `  ${'a'.repeat(120)}  `);
    const t = (await listChats(cfg, 'u1'))[0].title;
    expect(t).toHaveLength(80);
    expect(t.endsWith('…')).toBe(true);
  });

  it('toContext keeps the last 5 and maps answers', async () => {
    const turns = Array.from({ length: 7 }, (_, i) => turn(`q${i}`, i, i === 6 ? answer : undefined));
    const ctx = toContext(turns);
    expect(ctx.map((t) => t.question)).toEqual(['q2', 'q3', 'q4', 'q5', 'q6']);
    expect(ctx[4]).toEqual({ question: 'q6', answerText: 'ANSWERTEXT', reports: ['Pipeline'], periods: ['Q1'], filters: ['Stage = Won'], lookups: ['Acme deal'] });
    expect(toContext([{ question: 'c', at: 1, clarify: { reason: 'ambiguous', question: 'Which?', choices: ['a'] } }])[0])
      .toEqual({ question: 'c', reports: [], periods: [], filters: [], lookups: [], clarify: { question: 'Which?', choices: ['a'] } });
    expect(toContext([{ question: 'h', at: 1, reply: 'Hello!' }])[0])
      .toEqual({ question: 'h', reports: [], periods: [], filters: [], lookups: [], reply: 'Hello!' });
    expect(toContext([{ question: 'e', at: 1, error: { code: 'NO_DATA' } }])[0].failed).toBe(true);
  });

  it('toContext never carries the relationship diagram', () => {
    const diagram = { nodes: [{ id: 'Quote', label: 'Quote' }, { id: 'Account', label: 'Account' }], edges: [{ from: 'Quote', to: 'Account', label: 'AccountId', kind: 'lookup' as const }] };
    const ctx = toContext([turn('q', 1, { ...answer, diagram })])[0];
    expect(JSON.stringify(ctx)).not.toContain('AccountId');
    expect(ctx).not.toHaveProperty('diagram');
  });

  it('toContext never carries the approval journey', () => {
    const journey = { process: 'SECRETPROC', status: 'Pending' as const, plannedKnown: true, steps: [{ name: 'SECRETSTEP', status: 'pending' as const, actors: ['x'], date: null, waitingDays: 2, conditional: false }], earlier: [] };
    const ctx = toContext([turn('q', 1, { ...answer, journey })])[0];
    expect(JSON.stringify(ctx)).not.toContain('SECRET');
    expect(ctx).not.toHaveProperty('journey');
  });

  it('toContext: idColumn -1 gives no ids; an object map gives its related objects (M4)', () => {
    const setup: Answer = { ...answer, records: [{ ref: 'q1', title: 'Validation rules on Order', columns: ['Name'], rows: [['Rule_A']], idColumn: -1 }] };
    expect('records' in toContext([turn('q', 1, setup)])[0]).toBe(false);
    const map: Answer = { ...answer, records: [{ ref: 'q1', title: 'Quote relationships', columns: ['Direction', 'Field', 'Related object'], rows: [['outgoing', 'AccountId', 'Account']], idColumn: 2 }] };
    expect(toContext([turn('q', 1, map)])[0].records).toEqual([{ title: 'Quote relationships', ids: ['Account'] }]);
  });

  it('toContext carries record ids (max 10, empty cells keep their position) and notes; old turns stay unchanged', () => {
    const rows = [['', 'x'], ...Array.from({ length: 12 }, (_, i) => [`A${i}`, `N${i}`])];
    const mk = (idColumn?: number): Answer => ({
      ...answer, recordNotes: ['note one'],
      records: [{ ref: 'q1', title: 'Order', columns: ['Name', 'Num'], rows, ...(idColumn === undefined ? {} : { idColumn }) }],
    });
    const withCol = toContext([turn('q', 1, mk(1))])[0];
    expect(withCol.records).toEqual([{ title: 'Order', ids: ['x', 'N0', 'N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7', 'N8'] }]);
    expect(toContext([turn('q', 1, { ...answer, records: [{ ref: 'q1', title: 'T', columns: ['A'], rows: [['a'], [''], [null as unknown as string], ['d']] }] })])[0].records)
      .toEqual([{ title: 'T', ids: ['a', '—', '—', 'd'] }]);
    expect('records' in toContext([turn('q', 1, { ...answer, records: [{ ref: 'q1', title: 'T', columns: ['A'], rows: [[''], ['']] }] })])[0]).toBe(false);
    expect(withCol.notes).toEqual(['note one']);
    // old turn without idColumn uses column 0 (first row's empty cell is a placeholder, so 10 cells = placeholder + A0..A8)
    expect(toContext([turn('q', 1, mk())])[0].records?.[0].ids).toEqual(['—', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8']);
    const old = toContext([turn('q', 1, { ...answer, records: [] })])[0];
    expect('records' in old).toBe(false);
    expect('notes' in old).toBe(false);
    expect('records' in toContext([turn('q', 1, answer)])[0]).toBe(false);
  });
});
