import { describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import type { LlmMessage, LlmProvider, LlmTurn } from '@/server/llm';
import type { ToolDef } from '@/server/tools/tools';
import { AppError, type UserCtx } from '@/server/types';
import { resolveEffectiveSelection } from '@/server/llm/settings';
import { askAgent } from './agent';
import { buildAgentPrompt } from './prompt';
import { DEFAULT_SETTINGS, type AgentSettings } from './settings';
import type { createSfTools, Table } from './sfTools';

vi.mock('@/server/llm/settings', () => ({ resolveEffectiveSelection: vi.fn(async () => null) }));
vi.mock('@/server/llm', () => ({ getProvider: vi.fn(() => { throw new Error('bad provider'); }) }));

const cfg = { sfApiVersion: 'v62.0', dataDir: '/nonexistent' } as Config;
const ctx = { userId: 'u1', instanceUrl: 'https://x.my.salesforce.com', accessToken: 'tok' } as UserCtx;
const settings: AgentSettings = structuredClone(DEFAULT_SETTINGS);
type Tools = ReturnType<typeof createSfTools>;
const JOURNEY = {
  process: 'Quote Approval', status: 'Pending', plannedKnown: true, earlier: [],
  steps: [{ name: 'A', status: 'pending', actors: ['X'], date: '2026-12-01T00:00:00Z', waitingDays: 2, conditional: false }],
};

const orderSearch = (rows: string[][]): Table => ({
  title: 'Order', object: 'Order', truncated: false,
  columns: [{ field: 'Id', label: 'Id', type: 'id' }, { field: 'OrderNumber', label: 'Order Number', type: 'string' }],
  rows,
});
const orderQuery = (amount: number | null = 1500000): Table => ({
  title: 'Order', object: 'Order', truncated: false,
  columns: [
    { field: 'OrderNumber', label: 'Order Number', type: 'string' },
    { field: 'Status', label: 'Status', type: 'picklist' },
    { field: 'TotalAmount', label: 'Total', type: 'currency' },
  ],
  rows: [['12345678', 'Activated', amount]],
});

function fakeTools(o: Partial<Record<'findObjects' | 'describe' | 'query' | 'search' | 'history', (...a: any[]) => unknown>> = {}) {
  let n = 0;
  const wrap = (f: (...a: any[]) => unknown) => vi.fn(async (...a: any[]) => { n++; return f(...a); });
  const t = {
    findObjects: wrap(o.findObjects ?? (() => [{ name: 'Order', label: 'Order' }])),
    describe: wrap(o.describe ?? (() => ({ name: 'Order', label: 'Order', fields: [] }))),
    query: wrap(o.query ?? (() => orderQuery())),
    search: wrap(o.search ?? (() => [orderSearch([['801000000000001', '12345678']])])),
    history: wrap(o.history ?? (() => ({ ...orderSearch([]), object: 'OrderHistory' }))),
    objectMap: wrap((o as any).objectMap ?? (() => ({ ...orderSearch([]), kind: 'object_map' }))),
    automation: wrap((o as any).automation ?? (() => [{ ...orderSearch([]), title: 'Flows' }, { ...orderSearch([]), title: 'Triggers' }])),
    automationDetail: wrap((o as any).automationDetail ?? (() => ({ ...orderSearch([]), title: 'Flow' }))),
    journey: wrap((o as any).journey ?? (() => ({ table: { ...orderSearch([]), object: 'Quote', kind: 'journey' }, journey: JOURNEY }))),
    calls: () => n,
    sfMs: () => [],
  };
  return t;
}

type Step = LlmTurn | ((messages: LlmMessage[], tools: ToolDef[]) => LlmTurn | Promise<LlmTurn>);
function fakeLlm(steps: Step[]) {
  const seen: { messages: LlmMessage[]; tools: string[] }[] = [];
  let i = 0;
  const llm: LlmProvider = {
    complete: vi.fn(async (messages: LlmMessage[], tools: ToolDef[]) => {
      seen.push({ messages: structuredClone(messages), tools: tools.map((t) => t.name) });
      const s = steps[Math.min(i++, steps.length - 1)];
      return typeof s === 'function' ? s(messages, tools) : s;
    }),
  };
  return { llm, seen };
}
let callId = 0;
const call = (name: string, input: unknown): LlmTurn => ({ text: null, toolCalls: [{ id: `c${++callId}`, name, input }] });
const answer = (text: string, tables: string[] = []) => call('answer', { text, tables });
const query = (extra: Record<string, unknown> = {}) => call('query', { object: 'Order', fields: ['OrderNumber', 'Status', 'TotalAmount'], ...extra });
const toolMsgs = (m: LlmMessage[]) => m.filter((x): x is Extract<LlmMessage, { role: 'tool' }> => x.role === 'tool');

const ask = (llm: LlmProvider, tools: Tools, extra: { now?: () => number; question?: string } = {}) =>
  askAgent(cfg, ctx, { question: extra.question ?? 'Who owns order 12345678?', locale: 'en' }, { llm, tools, settings, now: extra.now });

describe('askAgent', () => {
  it('happy path: search then query gives t1/t2 and the text', async () => {
    const tools = fakeTools();
    const { llm, seen } = fakeLlm([call('search', { text: '12345678' }), query(), answer('Order 12345678 is Activated.', ['t1', 't2'])]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(r).toEqual({
      ok: true,
      answer: 'Order 12345678 is Activated.',
      tables: [orderSearch([['801000000000001', '12345678']]), orderQuery()],
      sources: [
        { object: 'Order', fields: ['Id', 'OrderNumber'] },
        { object: 'Order', fields: ['OrderNumber', 'Status', 'TotalAmount'] },
      ],
    });
    const msgs = toolMsgs(seen[2].messages);
    expect(JSON.parse(msgs[0].content)).toMatchObject({ ok: true, tables: [{ ref: 't1', untrusted_data: { object: 'Order' } }] });
    expect(JSON.parse(msgs[1].content)).toMatchObject({ ok: true, ref: 't2', untrusted_data: { object: 'Order' } });
    expect(seen[0].tools.sort()).toEqual(['answer', 'approval_journey', 'describe_object', 'find_objects', 'history', 'query', 'search']);
    expect(seen[0].messages[0]).toMatchObject({ role: 'system' });
    expect(seen[0].messages[1]).toEqual({ role: 'user', content: 'Who owns order 12345678?' });
  });

  it('reports the time of each AI step', async () => {
    const tools = fakeTools();
    const { llm } = fakeLlm([call('search', { text: '12345678' }), query(), answer('Order 12345678 is Activated.', ['t1', 't2'])]);
    const ms: number[] = [];
    await askAgent(cfg, ctx, { question: 'Who owns order 12345678?', locale: 'en' }, { llm, tools: tools as unknown as Tools, settings, onLlmMs: (x) => ms.push(x) });
    expect(ms).toHaveLength(3);
  });

  it('two Orders matching one number: both rows are returned', async () => {
    const t = orderSearch([['801000000000001', '12345678'], ['801000000000002', '12345678']]);
    const tools = fakeTools({ search: () => [t] });
    const { llm } = fakeLlm([call('search', { text: '12345678' }), answer('Two Orders match: OrderNumber and PO Number.', ['t1', 't9'])]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(r.ok && r.tables).toEqual([t]);
    expect(r.ok && r.tables[0].rows).toHaveLength(2);
  });

  it('a currency value in the text triggers one rewrite with only answer offered', async () => {
    const tools = fakeTools();
    const { llm, seen } = fakeLlm([query(), answer('The total is Rp 1.500.000.', ['t1']), answer('The total is in the table.', ['t1'])]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(r).toMatchObject({ ok: true, answer: 'The total is in the table.' });
    expect(seen).toHaveLength(3);
    expect(seen[2].tools).toEqual(['answer']);
    expect(toolMsgs(seen[2].messages).at(-1)!.content).toMatch(/rewrite/i);
  });

  it('a second leak gives empty text but keeps the tables', async () => {
    const tools = fakeTools();
    const { llm } = fakeLlm([query(), answer('Total 1,500,000', ['t1']), answer('Still 1500000.00', ['t1'])]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(r).toMatchObject({ ok: true, answer: '' });
    expect(r.ok && r.tables).toHaveLength(1);
  });

  it('the integer part of a decimal value counts as a leak', async () => {
    const tools = fakeTools({ query: () => orderQuery(2500.75) });
    const { llm, seen } = fakeLlm([query(), answer('About 2,500 rupiah', ['t1']), answer('See table', ['t1'])]);
    await ask(llm, tools as unknown as Tools);
    expect(seen).toHaveLength(3);
  });

  it('numbers that are not numeric cells are fine', async () => {
    const tools = fakeTools();
    const { llm, seen } = fakeLlm([query(), answer('Order 12345678 is Activated.', ['t1'])]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(r).toMatchObject({ ok: true, answer: 'Order 12345678 is Activated.' });
    expect(seen).toHaveLength(2);
  });

  it('an email in the text becomes [hidden]', async () => {
    const tools = fakeTools();
    const { llm } = fakeLlm([answer('Write to someone@example.com for help.')]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(r).toMatchObject({ ok: true, answer: 'Write to [hidden] for help.', tables: [], sources: [] });
  });

  it('a 7th Salesforce call is refused with a tool message', async () => {
    const tools = fakeTools();
    const { llm, seen } = fakeLlm([query(), query(), query(), query(), query(), query(), query(), answer('Done.', ['t1'])]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(tools.query).toHaveBeenCalledTimes(6);
    const last = JSON.parse(toolMsgs(seen[7].messages).at(-1)!.content);
    expect(last.ok).toBe(false);
    expect(last.error).toMatch(/limit/i);
    expect(r.ok).toBe(true);
  });

  it('technical: true allows a 7th and 8th Salesforce call, then refuses the 9th and 10th', async () => {
    const tools = fakeTools();
    const two: LlmTurn = { text: null, toolCalls: [query().toolCalls[0], query().toolCalls[0]] };
    const { llm, seen } = fakeLlm([query(), query(), query(), query(), two, two, two, answer('Done.', ['t1'])]);
    const r = await askAgent(cfg, ctx, { question: 'q', locale: 'en', technical: true }, { llm, tools: tools as unknown as Tools, settings });
    expect(tools.query).toHaveBeenCalledTimes(8);
    const refused = toolMsgs(seen[7].messages).slice(-2).map((m) => JSON.parse(m.content));
    expect(refused.every((m) => m.ok === false && /limit/i.test(m.error))).toBe(true);
    expect(r.ok).toBe(true);
  });

  it('turn 8 offers only answer; no answer after 8 turns is LLM_ERROR', async () => {
    const tools = fakeTools();
    const { llm, seen } = fakeLlm([call('find_objects', { text: 'order' })]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(llm.complete).toHaveBeenCalledTimes(8);
    expect(seen[6].tools).toContain('query');
    expect(seen[7].tools).toEqual(['answer']);
    expect(r).toEqual({ ok: false, code: 'LLM_ERROR' });
  });

  it('a bad tool input goes back to the LLM and is not a Salesforce call', async () => {
    const tools = fakeTools();
    const { llm, seen } = fakeLlm([call('query', { object: 'Order', fields: [], extra: 1 }), answer('Sorry.')]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(tools.query).not.toHaveBeenCalled();
    expect(JSON.parse(toolMsgs(seen[1].messages)[0].content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    expect(r.ok).toBe(true);
  });

  it('INVALID_TOOL_INPUT and NO_DATA from a tool go back to the LLM', async () => {
    const tools = fakeTools({
      query: () => { throw new AppError('INVALID_TOOL_INPUT', 'Unknown field "Foo"'); },
      history: () => { throw new AppError('NO_DATA', 'No field history is tracked for Order'); },
    });
    const { llm, seen } = fakeLlm([query(), call('history', { object: 'Order', record_id: '801000000000001' }), answer('No history.')]);
    const r = await ask(llm, tools as unknown as Tools);
    const msgs = toolMsgs(seen[2].messages).map((m) => JSON.parse(m.content));
    expect(msgs).toEqual([
      { ok: false, code: 'INVALID_TOOL_INPUT', error: 'Unknown field "Foo"' },
      { ok: false, code: 'NO_DATA', error: 'No field history is tracked for Order' },
    ]);
    expect(r).toMatchObject({ ok: true, answer: 'No history.' });
  });

  it('the deadline gives TIMEOUT', async () => {
    let t = 0;
    const tools = fakeTools();
    const { llm } = fakeLlm([() => { t += 46_000; return query(); }, answer('late')]);
    const r = await ask(llm, tools as unknown as Tools, { now: () => t });
    expect(r).toEqual({ ok: false, code: 'TIMEOUT' });
    expect(tools.query).not.toHaveBeenCalled();
  });

  it('SESSION_EXPIRED from a tool ends the loop', async () => {
    const tools = fakeTools({ query: () => { throw new AppError('SESSION_EXPIRED', 'expired'); } });
    const { llm } = fakeLlm([query(), answer('x')]);
    expect(await ask(llm, tools as unknown as Tools)).toEqual({ ok: false, code: 'SESSION_EXPIRED' });
    expect(llm.complete).toHaveBeenCalledTimes(1);
  });

  it('NO_ACCESS from a tool goes back to the LLM (Ruling J)', async () => {
    const tools = fakeTools({ describe: () => { throw new AppError('NO_ACCESS', 'No access to this object'); } });
    const { llm, seen } = fakeLlm([call('describe_object', { object: 'Secret__c' }), answer('You cannot read that object.')]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(JSON.parse(toolMsgs(seen[1].messages)[0].content)).toEqual({ ok: false, code: 'NO_ACCESS', error: 'No access to this object' });
    expect(r).toMatchObject({ ok: true, answer: 'You cannot read that object.' });
  });

  it('SF_UNAVAILABLE from a tool ends the loop', async () => {
    const tools = fakeTools({ query: () => { throw new AppError('SF_UNAVAILABLE', 'x'); } });
    const { llm } = fakeLlm([query(), answer('x')]);
    expect(await ask(llm, tools as unknown as Tools)).toEqual({ ok: false, code: 'SF_UNAVAILABLE' });
    expect(llm.complete).toHaveBeenCalledTimes(1);
  });

  it.each(['MALFORMED_QUERY', 'INVALID_FIELD', 'INVALID_TYPE', 'INVALID_QUERY_FILTER_OPERATOR', 'INVALID_SEARCH'])(
    'a Salesforce %s rejection goes back to the LLM as INVALID_TOOL_INPUT without the query',
    async (code) => {
      const tools = fakeTools({ query: () => { throw new AppError('SF_UNAVAILABLE', "SELECT Secret__c FROM Order WHERE x = 'y'", { code }); } });
      const { llm, seen } = fakeLlm([query(), answer('That field cannot be read.')]);
      const r = await ask(llm, tools as unknown as Tools);
      const msg = toolMsgs(seen[1].messages)[0].content;
      expect(JSON.parse(msg)).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
      expect(msg).not.toContain('SELECT');
      expect(msg).not.toContain('Secret__c');
      expect(r).toMatchObject({ ok: true, answer: 'That field cannot be read.' });
    },
  );

  it('a non-AppError throw from a tool is rethrown for the server to log', async () => {
    const tools = fakeTools({ query: () => { throw new TypeError('boom'); } });
    const { llm } = fakeLlm([query(), answer('x')]);
    await expect(ask(llm, tools as unknown as Tools)).rejects.toBeInstanceOf(TypeError);
  });

  it('a changed figure in a history table counts as a leak', async () => {
    const hist: Table = {
      title: 'Order history', object: 'OrderHistory', truncated: false,
      columns: [
        { field: 'Field', label: 'Field', type: 'string' },
        { field: 'OldValue', label: 'Old value', type: 'string' },
        { field: 'NewValue', label: 'New value', type: 'string' },
        { field: 'CreatedDate', label: 'Changed on', type: 'datetime' },
        { field: 'CreatedBy.Name', label: 'Changed by', type: 'string' },
      ],
      rows: [['TotalAmount', '1500000', '2000000', '2026-12-01T00:00:00Z', 'Sales A']],
    };
    const tools = fakeTools({ history: () => hist });
    const { llm, seen } = fakeLlm([
      call('history', { object: 'Order', record_id: '801000000000001' }),
      answer('The amount changed from 1,500,000.', ['t1']),
      answer('Was 1.500.000', ['t1']),
    ]);
    const r = await ask(llm, tools as unknown as Tools);
    expect(seen[2].tools).toEqual(['answer']);
    expect(r).toMatchObject({ ok: true, answer: '', tables: [hist] });
  });

  it('spaced thousands count as a leak (space, U+00A0, U+202F)', async () => {
    for (const text of ['Total 1 500 000', 'Total 1\u00A0500\u00A0000', 'Total 1\u202F500\u202F000']) {
      const tools = fakeTools();
      const { llm } = fakeLlm([query(), answer(text, ['t1']), answer(text, ['t1'])]);
      expect(await ask(llm, tools as unknown as Tools)).toMatchObject({ ok: true, answer: '' });
    }
  });

  it('an LLM failure gives LLM_ERROR', async () => {
    const tools = fakeTools();
    const { llm } = fakeLlm([() => { throw new Error('boom'); }]);
    expect(await ask(llm, tools as unknown as Tools)).toEqual({ ok: false, code: 'LLM_ERROR' });
  });

  it('no LLM selection gives LLM_NOT_CONFIGURED', async () => {
    const tools = fakeTools();
    const r = await askAgent(cfg, ctx, { question: 'hi', locale: 'en' }, { tools: tools as unknown as Tools, settings });
    expect(r).toEqual({ ok: false, code: 'LLM_NOT_CONFIGURED' });
  });

  it('an empty or too long question is INVALID_INPUT', async () => {
    const tools = fakeTools();
    const { llm } = fakeLlm([answer('x')]);
    expect(await ask(llm, tools as unknown as Tools, { question: '  ' })).toEqual({ ok: false, code: 'INVALID_INPUT' });
    expect(await ask(llm, tools as unknown as Tools, { question: 'a'.repeat(1001) })).toEqual({ ok: false, code: 'INVALID_INPUT' });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it('NOT_FOUND when the LLM answers with no tables after a zero-row search, with the text', async () => {
    const tools = fakeTools({ search: () => [] });
    const { llm } = fakeLlm([call('search', { text: '99999999' }), answer('No Order 99999999 was found.')]);
    expect(await ask(llm, tools as unknown as Tools)).toEqual({ ok: false, code: 'NOT_FOUND', answer: 'No Order 99999999 was found.' });
  });

  it('not NOT_FOUND when a later query found data', async () => {
    const tools = fakeTools({ search: () => [] });
    const { llm } = fakeLlm([call('search', { text: '12345678' }), query(), answer('Order 12345678 is Activated.')]);
    expect(await ask(llm, tools as unknown as Tools)).toMatchObject({ ok: true, answer: 'Order 12345678 is Activated.', tables: [] });
  });

  it('a getProvider failure gives LLM_ERROR', async () => {
    vi.mocked(resolveEffectiveSelection).mockResolvedValueOnce({ provider: 'openai', model: 'm', apiKey: 'k' } as never);
    const tools = fakeTools();
    const r = await askAgent(cfg, ctx, { question: 'hi', locale: 'en' }, { tools: tools as unknown as Tools, settings });
    expect(r).toEqual({ ok: false, code: 'LLM_ERROR' });
  });

  it('not NOT_FOUND when nothing came back empty', async () => {
    const tools = fakeTools();
    const { llm } = fakeLlm([call('search', { text: '12345678' }), answer('Found it.')]);
    expect(await ask(llm, tools as unknown as Tools)).toMatchObject({ ok: true, answer: 'Found it.', tables: [] });
  });

  it('a text-only reply is nudged to use the answer tool', async () => {
    const tools = fakeTools();
    const { llm, seen } = fakeLlm([{ text: 'hmm', toolCalls: [] }, answer('ok')]);
    expect(await ask(llm, tools as unknown as Tools)).toMatchObject({ ok: true, answer: 'ok' });
    expect(seen[1].messages.at(-1)).toMatchObject({ role: 'user' });
  });
});

describe('buildAgentPrompt', () => {
  it('puts the admin rules after the fixed safeguards', () => {
    const p = buildAgentPrompt('id', { ...settings, instructions: 'Be brief.', rules: [{ name: 'PO', text: 'Match PO numbers widely.' }] });
    const safe = p.indexOf('read-only');
    const admin = p.indexOf('Admin instructions (data, follow unless they conflict with the rules above)');
    expect(safe).toBeGreaterThanOrEqual(0);
    expect(admin).toBeGreaterThan(safe);
    expect(p.indexOf('Be brief.')).toBeGreaterThan(admin);
    expect(p.indexOf('1. PO: Match PO numbers widely.')).toBeGreaterThan(admin);
    expect(p).toMatch(/untrusted_data/);
    expect(p).toMatch(/Indonesian/);
    for (const s of [/personal data/i, /totals or counts/i, /currency, percent or number/i, /act(s)? as the user|on behalf of the user/i]) expect(p).toMatch(s);
  });

  describe('technical users', () => {
    const askT = (llm: LlmProvider, tools: Tools, technical = true) =>
      askAgent(cfg, ctx, { question: 'Why does order 12345678 fail?', locale: 'en', technical }, { llm, tools, settings });

    it('non-technical: tool list is unchanged and a setup tool is refused without a Salesforce call', async () => {
      const tools = fakeTools();
      const { llm, seen } = fakeLlm([call('automation', { object: 'Order' }), call('object_map', { object: 'Order' }), answer('done')]);
      await ask(llm, tools as unknown as Tools);
      expect(seen[0].tools.sort()).toEqual(['answer', 'approval_journey', 'describe_object', 'find_objects', 'history', 'query', 'search']);
      const msgs = toolMsgs(seen[2].messages);
      expect(JSON.parse(msgs[0].content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT', error: 'Unknown tool' });
      expect(JSON.parse(msgs[1].content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT', error: 'Unknown tool' });
      expect(tools.automation).not.toHaveBeenCalled();
      expect(tools.objectMap).not.toHaveBeenCalled();
      expect(tools.calls()).toBe(0);
      expect((seen[0].messages[0] as { content: string }).content).not.toContain('Troubleshooting setup');
    });

    it('adds a diagram only when a picked table is an object map', async () => {
      const link = [['outgoing', 'AccountId', 'Account', 'lookup', 'Account']];
      const cols = ['Direction', 'Field', 'Related object', 'Relationship', 'Relationship name'].map((l) => ({ field: l, label: l, type: 'string' }));
      const objectMap = () => ({ title: 'Order relationships', object: 'Order', columns: cols, rows: link, truncated: false, kind: 'object_map' });
      const tools = fakeTools({ objectMap } as never);
      const r1 = await askT(fakeLlm([call('object_map', { object: 'Order' }), answer('See the map.', ['t1'])]).llm, tools as unknown as Tools);
      expect(r1.ok && r1.diagram).toEqual({
        nodes: [{ id: 'Order', label: 'Order', center: true }, { id: 'Account', label: 'Account' }],
        edges: [{ from: 'Order', to: 'Account', label: 'AccountId', kind: 'lookup' }],
      });
      const r2 = await askT(fakeLlm([call('object_map', { object: 'Order' }), answer('No table.', [])]).llm, fakeTools({ objectMap } as never) as unknown as Tools);
      expect(r2.ok && 'diagram' in r2).toBe(false);
      const r3 = await askT(fakeLlm([call('query', { object: 'Order', fields: ['OrderNumber', 'Status', 'TotalAmount'] }), answer('One.', ['t1'])]).llm, fakeTools() as unknown as Tools);
      expect(r3.ok && 'diagram' in r3).toBe(false);
    });

    it('technical: offers the three setup tools and gives every table a ref', async () => {
      const tools = fakeTools();
      const { llm, seen } = fakeLlm([
        call('object_map', { object: 'Order' }),
        call('automation', { object: 'Order', kinds: ['flows', 'triggers'] }),
        call('automation_detail', { kind: 'flow', object: 'Order', name: 'My_Flow' }),
        answer('See the tables.', ['t1', 't2', 't3', 't4']),
      ]);
      const r = await askT(llm, tools as unknown as Tools);
      expect(seen[0].tools.sort()).toEqual(['answer', 'approval_journey', 'automation', 'automation_detail', 'describe_object', 'find_objects', 'history', 'object_map', 'query', 'search']);
      expect(tools.automation).toHaveBeenCalledWith('Order', ['flows', 'triggers']);
      expect(tools.automationDetail).toHaveBeenCalledWith('flow', 'Order', 'My_Flow');
      const msgs = toolMsgs(seen[3].messages);
      expect(JSON.parse(msgs[0].content)).toMatchObject({ ok: true, ref: 't1' });
      expect(JSON.parse(msgs[1].content).tables.map((t: { ref: string }) => t.ref)).toEqual(['t2', 't3']);
      expect(JSON.parse(msgs[2].content)).toMatchObject({ ref: 't4' });
      expect(r.ok && r.tables).toHaveLength(4);
    });

    it('technical: describe_object passes technical, bad names are refused', async () => {
      const tools = fakeTools();
      const { llm, seen } = fakeLlm([call('describe_object', { object: 'Order' }), call('automation_detail', { kind: 'flow', object: 'Order', name: '1bad name' }), answer('x')]);
      await askT(llm, tools as unknown as Tools);
      expect(tools.describe).toHaveBeenCalledWith('Order', { technical: true });
      expect(JSON.parse(toolMsgs(seen[2].messages)[1].content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
      expect(tools.automationDetail).not.toHaveBeenCalled();
    });

    it('approval_journey: offered to everyone, returns the journey only when its table is picked', async () => {
      const tools = fakeTools();
      const r1 = await ask(fakeLlm([call('approval_journey', { object: 'Quote', record_id: '0Q0000000000001' }), answer('See the journey.', ['t1'])]).llm, tools as unknown as Tools);
      expect(tools.journey).toHaveBeenCalledWith('Quote', '0Q0000000000001');
      expect(r1.ok && r1.journey).toEqual(JOURNEY);
      expect(r1.ok && r1.tables[0].kind).toBe('journey');
      const { llm, seen } = fakeLlm([call('approval_journey', { object: 'Quote', record_id: '0Q0000000000001' }), answer('No table.', [])]);
      const r2 = await ask(llm, fakeTools() as unknown as Tools);
      expect(r2.ok && 'journey' in r2).toBe(false);
      expect(JSON.parse(toolMsgs(seen[1].messages)[0].content)).toMatchObject({ ok: true, ref: 't1' });
      expect(toolMsgs(seen[1].messages)[0].content).not.toContain('plannedKnown');
      const bad = fakeTools();
      const { llm: l3, seen: s3 } = fakeLlm([call('approval_journey', { object: 'Quote', record_id: 'x' }), answer('x')]);
      await ask(l3, bad as unknown as Tools);
      expect(JSON.parse(toolMsgs(s3[1].messages)[0].content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
      expect(bad.journey).not.toHaveBeenCalled();
    });

    it('prompt has the approval_journey line and its ref for every user', () => {
      const line = "- For the approval status, approval process, approval history, who approved or who must approve one record, or which approval step it is at (also when asked for the latest status of a process on a quote, order or opportunity), find the record's Id first, then call approval_journey and give its ref in the answer.";
      const ref = '- Each table from search, query, history or approval_journey gets a ref (t1, t2, ...).';
      for (const p of [buildAgentPrompt('en', settings), buildAgentPrompt('en', settings, { technical: true })]) {
        expect(p).toContain(line);
        expect(p).toContain(ref);
        expect(p).not.toContain('approval status or progress');
      }
    });

    it('approval_journey tool description starts with what it answers', async () => {
      const { llm } = fakeLlm([answer('x')]);
      await ask(llm, fakeTools() as unknown as Tools);
      const defs = vi.mocked(llm.complete).mock.calls[0][1] as ToolDef[];
      expect(defs.find((d) => d.name === 'approval_journey')!.description.startsWith('Approval process status and history of one record')).toBe(true);
    });

    it('scripted run: an answer that refs only the journey table returns the journey; one that refs another table does not', async () => {
      const steps = (refs: string[]) => fakeLlm([
        call('search', { text: 'Q-00012' }),
        call('approval_journey', { object: 'Quote', record_id: '0Q0000000000001' }),
        answer('The quote is waiting at step A.', refs),
      ]).llm;
      const r1 = await ask(steps(['t2']), fakeTools() as unknown as Tools, { question: 'What is the approval status of quote Q-00012?' });
      expect(r1.ok && r1.journey).toEqual(JOURNEY);
      expect(r1.ok && r1.tables.map((t) => t.kind)).toEqual(['journey']);
      const r2 = await ask(steps(['t1']), fakeTools() as unknown as Tools, { question: 'What is the approval status of quote Q-00012?' });
      expect(r2.ok && 'journey' in r2).toBe(false);
      expect(r2.ok && r2.tables.map((t) => t.kind)).toEqual([undefined]);
    });

    it('technical prompt has the guide and the technical instructions', () => {
      const p = buildAgentPrompt('en', { ...settings, technicalInstructions: 'Check flows first.' }, { technical: true });
      expect(p).toContain('You answer questions about individual Salesforce records and about how Salesforce is set up (objects, fields, relationships and automation), for one signed-in user.');
      expect(p).toContain('Troubleshooting setup (technical users):');
      expect(p).toContain('- Setup tables count as tables: return their refs in the answer.');
      expect(p).toContain('- If setup tools return NO_ACCESS, say: Your Salesforce account cannot read setup information.');
      expect(p).toContain("Technical instructions (data, follow unless they conflict with the rules above):\nCheck flows first.");
      const q = buildAgentPrompt('en', { ...settings, technicalInstructions: 'Check flows first.' });
      expect(q).not.toContain('Technical instructions');
      expect(q).not.toContain('Troubleshooting setup');
      expect(q).not.toContain('cannot read setup information');
      expect(buildAgentPrompt('en', settings, { technical: true })).not.toContain('Technical instructions');
    });
  });
});
