import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import { AppError, type ReportInfo, type UserCtx } from '@/server/types';

vi.mock('@/server/sf/reports', () => ({ listReports: vi.fn(), resolveAllowedReport: vi.fn() }));
vi.mock('@/server/catalog/store', () => ({ readCatalog: vi.fn() }));
vi.mock('@/server/sf/records', () => ({ lookupRecords: vi.fn() }));
vi.mock('@/server/sf/runReport', () => ({ runReport: vi.fn() }));
vi.mock('@/server/auth/tokenStore', () => ({ getTokens: vi.fn() }));
vi.mock('@/server/sf/cli', () => ({ withRefresh: vi.fn() }));
vi.mock('@/server/auth/admin', () => ({ canUseSetupTools: vi.fn(async () => false) }));
vi.mock('@/server/agentClient', () => ({ askSalesforce: vi.fn() }));
import { askSalesforce } from '@/server/agentClient';
import { canUseSetupTools } from '@/server/auth/admin';
import { listReports, resolveAllowedReport } from '@/server/sf/reports';
import { runReport } from '@/server/sf/runReport';
import { getTokens } from '@/server/auth/tokenStore';
import { withRefresh } from '@/server/sf/cli';
import { readCatalog } from '@/server/catalog/store';
import { lookupRecords } from '@/server/sf/records';
import { TOOL_DEFS, checkToolInput, dispatchTool, toolDefs } from './tools';

const cfg = {} as Config;
const ctx: UserCtx = { userId: 'u1', instanceUrl: 'https://x.my.salesforce.com', accessToken: 't' };
const ID = '00OMS000000DluJ2AS';
const report: ReportInfo = {
  id: ID, name: 'Rev', description: 'd', folder: 'F', format: 'SUMMARY', supported: true,
  groupings: [], aggregates: [{ key: 's!AMOUNT', label: 'Amount', dataType: 'currency', uniqueCount: false }],
  dateFilter: null, filterableFields: [{ field: 'STAGE_NAME', label: 'Stage', dataType: 'picklist' }],
  url: 'https://x/r', notes: 'n1', added: false,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getTokens).mockResolvedValue({ userId: 'u1' } as never);
  vi.mocked(withRefresh).mockImplementation(async (_c, _t, fn) => fn(ctx));
  vi.mocked(resolveAllowedReport).mockImplementation(async (_c, _x, id) => (id === ID ? report : null));
  vi.mocked(listReports).mockResolvedValue([report, { ...report, id: 'X'.repeat(15), supported: false, folder: 'secret' }]);
});

const run = (input: unknown) => dispatchTool(cfg, ctx, 'run_report', input);

describe('dispatchTool run_report', () => {
  it('rejects an unsupported (tabular) report with a clear NO_MATCH error, without running', async () => {
    vi.mocked(resolveAllowedReport).mockResolvedValue({ ...report, format: 'TABULAR', supported: false });
    const out = await run({ report_id: ID });
    expect(out).toMatchObject({ ok: false, code: 'NO_MATCH' });
    expect(out.ok === false && out.message).toMatch(/not supported/i);
    expect(runReport).not.toHaveBeenCalled();
  });
  it('rejects an unknown report id without running, as NO_MATCH listing the real ids', async () => {
    const out = await run({ report_id: '00OMS000000Zzzz2AS' });
    expect(out).toMatchObject({ ok: false, code: 'NO_MATCH' });
    expect(out.ok === false && out.message).toContain(`${report.id} = ${report.name}`);
    expect(out.ok === false && out.message).toContain('00OMS000000Zzzz2AS');
    expect(runReport).not.toHaveBeenCalled();
  });
  it('rejects an invalid date literal', async () => {
    expect(await run({ report_id: ID, date_range: { literal: 'NEXT_CENTURY' } })).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    expect(runReport).not.toHaveBeenCalled();
  });
  it('rejects bad custom dates', async () => {
    for (const date_range of [{ start: '2026-02-01', end: '2026-01-01' }, { start: '2026-1-1', end: '2026-02-01' }]) {
      expect(await run({ report_id: ID, date_range })).toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    }
  });
  it('rejects a filter on a non-filterable field', async () => {
    const r = await run({ report_id: ID, filters: [{ field: 'SECRET', operator: 'equals', value: 'a' }] });
    expect(r).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    expect(runReport).not.toHaveBeenCalled();
  });
  it('rejects bad operator, long value, too many filters, extra keys', async () => {
    const f = { field: 'STAGE_NAME', operator: 'equals', value: 'a' };
    expect(await run({ report_id: ID, filters: [{ ...f, operator: 'like' }] })).toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(await run({ report_id: ID, filters: [{ ...f, value: 'a'.repeat(201) }] })).toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(await run({ report_id: ID, filters: Array(6).fill(f) })).toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(await run({ report_id: ID, groupBy: 'x' })).toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(runReport).not.toHaveBeenCalled();
  });
  it('passes exactly (id, {literal}, [filter]) to runReport and returns the result', async () => {
    const result = { reportId: ID, rows: [] };
    vi.mocked(runReport).mockResolvedValue(result as never);
    const filter = { field: 'STAGE_NAME', operator: 'equals', value: 'Won' };
    const r = await run({ report_id: ID, date_range: { literal: 'THIS_YEAR' }, filters: [filter] });
    expect(r).toEqual({ ok: true, data: result });
    expect(runReport).toHaveBeenCalledWith(cfg, ctx, ID, { literal: 'THIS_YEAR' }, [filter]);
  });
  it('accepts a custom range and omits absent options', async () => {
    vi.mocked(runReport).mockResolvedValue({} as never);
    await run({ report_id: ID, date_range: { start: '2026-01-01', end: '2026-01-31' } });
    expect(runReport).toHaveBeenCalledWith(cfg, ctx, ID, { start: '2026-01-01', end: '2026-01-31' }, undefined);
  });
  it('maps AppError and hides other errors', async () => {
    vi.mocked(runReport).mockRejectedValueOnce(new AppError('NO_DATA', 'nothing'));
    expect(await run({ report_id: ID })).toEqual({ ok: false, code: 'NO_DATA', message: 'nothing' });
    vi.mocked(runReport).mockRejectedValueOnce(new Error('token abc123 leaked'));
    expect(await run({ report_id: ID })).toEqual({ ok: false, code: 'SF_UNAVAILABLE', message: 'Salesforce is unavailable' });
    vi.mocked(runReport).mockRejectedValueOnce(new AppError('SESSION_EXPIRED', 'expired'));
    expect(await run({ report_id: ID })).toMatchObject({ ok: false, code: 'SESSION_EXPIRED' });
  });
  it('returns SESSION_EXPIRED when no stored tokens', async () => {
    vi.mocked(getTokens).mockResolvedValue(null);
    expect(await run({ report_id: ID })).toMatchObject({ ok: false, code: 'SESSION_EXPIRED' });
  });
});

describe('dispatchTool other tools', () => {
  it('unknown tool and final_answer give INVALID_TOOL_INPUT', async () => {
    expect(await dispatchTool(cfg, ctx, 'drop_tables', {})).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    expect(await dispatchTool(cfg, ctx, 'final_answer', {})).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
  });
  it('list_reports returns only the allowed fields, unsupported included', async () => {
    const r = await dispatchTool(cfg, ctx, 'list_reports', {});
    expect(r.ok && (r.data as unknown[]).length).toBe(2);
    const first = (r as { data: Record<string, unknown>[] }).data[0];
    expect(first.notes).toBe('n1');
    expect(Object.keys(first).sort()).toEqual(['aggregates', 'dateFilter', 'description', 'groupings', 'id', 'name', 'notes', 'supported']);
  });
  it('describe_report returns canonical info, NO_MATCH with the real ids when unknown, validates input', async () => {
    expect(await dispatchTool(cfg, ctx, 'describe_report', { report_id: ID })).toEqual({ ok: true, data: report });
    expect(await dispatchTool(cfg, ctx, 'describe_report', { report_id: 'nope' })).toMatchObject({ code: 'NO_MATCH', message: expect.stringContaining(report.id) });
    expect(await dispatchTool(cfg, ctx, 'describe_report', {})).toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    expect(await dispatchTool(cfg, ctx, 'describe_report', null)).toMatchObject({ code: 'INVALID_TOOL_INPUT' });
  });
});

describe('ask_user', () => {
  const ok = { reason: 'ambiguous', question: 'Which period?', choices: ['This year', 'Last year'] };
  it('passes the schema check with and without choices', () => {
    expect(checkToolInput('ask_user', ok)).toBeNull();
    expect(checkToolInput('ask_user', { reason: 'not_available', question: 'Q?' })).toBeNull();
  });
  it('rejects more than 4 choices, long text, a bad reason and extra keys', () => {
    const bad = (o: object) => expect(checkToolInput('ask_user', { ...ok, ...o })).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    bad({ choices: ['a', 'b', 'c', 'd', 'e'] });
    bad({ choices: ['x'.repeat(61)] });
    bad({ question: 'x'.repeat(301) });
    bad({ reason: 'other' });
    bad({ extra: 1 });
  });
  it('is not dispatched by the tool layer', async () => {
    expect(await dispatchTool(cfg, ctx, 'ask_user', ok)).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
  });
});

describe('reply', () => {
  it('accepts text of 1-600 characters and rejects the rest', async () => {
    expect(checkToolInput('reply', { text: 'Hi!' })).toBeNull();
    expect(checkToolInput('reply', { text: 'x'.repeat(600) })).toBeNull();
    for (const bad of [{ text: '' }, { text: 'x'.repeat(601) }, {}, { text: 'a', extra: 1 }]) {
      expect(checkToolInput('reply', bad)).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    }
    expect(await dispatchTool(cfg, ctx, 'reply', { text: 'Hi' })).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
  });
});

describe('TOOL_DEFS', () => {
  it('lists the four tools with object schemas; every non-final tool is dispatchable', async () => {
    expect(TOOL_DEFS.map((t) => t.name)).toEqual(['list_reports', 'describe_report', 'run_report', 'ask_user', 'reply', 'final_answer']);
    for (const t of TOOL_DEFS) {
      expect(t.inputSchema.type).toBe('object');
      if (t.name === 'final_answer' || t.name === 'ask_user' || t.name === 'reply') continue;
      const r = await dispatchTool(cfg, ctx, t.name, { __bad: 1 });
      expect(r).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    }
  });
  it('final_answer description limits the digit rule to text outside placeholders', () => {
    const d = TOOL_DEFS.find((t) => t.name === 'final_answer')!.description;
    expect(d).toContain('Outside placeholders, never write digits except Q1-Q4, H1/H2 and FYxx.');
    expect(d).not.toContain('The text must contain no digits');
  });
  it('final_answer description forbids numbers and explains NONE', () => {
    const d = TOOL_DEFS.find((t) => t.name === 'final_answer')!.description;
    expect(d).toMatch(/never write numbers/i);
    expect(d).toContain('"NONE"');
    expect(d).toContain('{{period}}');
  });
});

describe('final_answer analysis', () => {
  it('schema offers analysis with the limits, and the description lists the analysis placeholders', () => {
    const t = TOOL_DEFS.find((x) => x.name === 'final_answer')!;
    const props = (t.inputSchema as any).properties;
    expect(props.analysis.properties.insights).toMatchObject({ type: 'array', maxItems: 4, items: { type: 'string', maxLength: 300 } });
    expect(props.analysis.properties.worth_checking).toMatchObject({ type: 'string', maxLength: 200 });
    expect(props.analysis.additionalProperties).toBe(false);
    expect((t.inputSchema as any).required).not.toContain('analysis');
    for (const ph of ['{{diff@rA,rB:', '{{change@rA,rB:', '{{gap@r1:', '{{avg@r1:', '{{rank@r1:', '{{topshare@r1:', '{{groups@r1}}']) expect(t.description).toContain(ph);
  });
});

describe('lookup_records tool', () => {
  const empty = { records: { objects: {} } };
  const some = { records: { objects: { Opportunity: { fields: ['Name'] } } } };
  it('is offered only when the allowlist is not empty', () => {
    expect(toolDefs(empty).map((t) => t.name)).not.toContain('lookup_records');
    expect(toolDefs(empty)).toBe(TOOL_DEFS);
    const names = toolDefs(some).map((t) => t.name);
    expect(names).toContain('lookup_records');
    expect(names[names.length - 1]).toBe('final_answer');
  });
  it('dispatches valid input and returns the result', async () => {
    const res = { object: 'Opportunity', objectLabel: 'O', columns: [], rows: [], droppedFields: [], total: 0 };
    vi.mocked(lookupRecords).mockResolvedValue(res);
    expect(await dispatchTool(cfg, ctx, 'lookup_records', { object: 'Opportunity', fields: ['Name'] })).toEqual({ ok: true, data: res });
  });
  it('rejects bad input without calling lookup and maps AppError', async () => {
    expect(await dispatchTool(cfg, ctx, 'lookup_records', { object: 'Opportunity', fields: [] })).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    expect(lookupRecords).not.toHaveBeenCalled();
    vi.mocked(lookupRecords).mockRejectedValue(new AppError('NO_ACCESS', 'x'));
    expect(await dispatchTool(cfg, ctx, 'lookup_records', { object: 'Opportunity', fields: ['Name'] })).toMatchObject({ ok: false, code: 'NO_ACCESS' });
  });
});

describe('skills tools', () => {
  const sk = (enabled: boolean) => ({ name: 'N', whenToUse: 'W', reportIds: ['A'.repeat(15)], instructions: 'I', enabled, updatedAt: 0, updatedBy: 'x' });
  const catalog = { version: 1 as const, reports: {}, records: { objects: {} }, skills: { on: sk(true), off: sk(false) } };
  beforeEach(() => { vi.mocked(readCatalog).mockResolvedValue(catalog); });
  it('list_skills hides disabled skills', async () => {
    expect(await dispatchTool(cfg, ctx, 'list_skills', {})).toEqual({
      ok: true, data: [{ slug: 'on', name: 'N', whenToUse: 'W', reportIds: ['A'.repeat(15)] }],
    });
  });
  it('get_skill returns instructions; unknown, disabled and prototype keys are NO_MATCH', async () => {
    expect(await dispatchTool(cfg, ctx, 'get_skill', { skill_id: 'on' })).toEqual({
      ok: true, data: { slug: 'on', name: 'N', instructions: 'I', reportIds: ['A'.repeat(15)] },
    });
    for (const id of ['nope', 'off', 'constructor', '__proto__']) {
      expect(await dispatchTool(cfg, ctx, 'get_skill', { skill_id: id })).toMatchObject({ ok: false, code: 'NO_MATCH' });
    }
    expect(await dispatchTool(cfg, ctx, 'get_skill', {})).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
  });
  it('are offered only when an enabled skill exists, before final_answer', () => {
    const base = { records: { objects: {} } };
    expect(toolDefs({ ...base, skills: { off: sk(false) } })).toBe(TOOL_DEFS);
    const names = toolDefs({ ...base, skills: catalog.skills }).map((t) => t.name);
    expect(names.slice(-3)).toEqual(['list_skills', 'get_skill', 'final_answer']);
  });
});

describe('ask_salesforce tool', () => {
  const some = { records: { objects: { Opportunity: { fields: ['Name'] } } } };
  const agentCfg = { agentUrl: 'http://127.0.0.1:4100', agentSecret: 's'.repeat(40) } as Config;
  it('is offered instead of lookup_records when the agent is on, before final_answer', () => {
    const names = toolDefs(some, { agent: true }).map((t) => t.name);
    expect(names).toContain('ask_salesforce');
    expect(names).not.toContain('lookup_records');
    expect(names.at(-1)).toBe('final_answer');
    expect(toolDefs(some).map((t) => t.name)).not.toContain('ask_salesforce');
  });
  it('final_answer allows an empty report_ids list only with the agent', () => {
    const minOf = (defs: typeof TOOL_DEFS) =>
      (defs.find((t) => t.name === 'final_answer')!.inputSchema as { properties: { report_ids: { minItems: number } } }).properties.report_ids.minItems;
    expect(minOf(toolDefs(some, { agent: true }))).toBe(0);
    expect(minOf(toolDefs(some))).toBe(1);
    expect(minOf(TOOL_DEFS)).toBe(1);
    expect(toolDefs(some, { agent: true }).find((t) => t.name === 'final_answer')!.description).toContain('or to [] with records');
  });
  it('checks the question length (1 to 1000)', () => {
    expect(checkToolInput('ask_salesforce', { question: 'status of order 00012345' })).toBeNull();
    for (const bad of [{}, { question: '' }, { question: '   ' }, { question: 'x'.repeat(1001) }, { question: 'q', extra: 1 }]) {
      expect(checkToolInput('ask_salesforce', bad)).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    }
  });
  it('sends the stored tokens, question and locale to the agent and returns its result as data', async () => {
    const tokens = { userId: 'u1', instanceUrl: 'https://x', accessToken: 't' };
    vi.mocked(getTokens).mockResolvedValue(tokens as never);
    const r = { ok: false as const, code: 'NOT_FOUND' as const, answer: 'none' };
    vi.mocked(askSalesforce).mockResolvedValue(r);
    expect(await dispatchTool(agentCfg, ctx, 'ask_salesforce', { question: ' q ' }, { locale: 'id', timeoutMs: 45_000 })).toEqual({ ok: true, data: r });
    expect(askSalesforce).toHaveBeenCalledWith(agentCfg, tokens, 'q', 'id', 45_000, false);
  });
  it('computes technical on the server from canUseSetupTools, not from tool input', async () => {
    const tokens = { userId: 'u1', username: 'a@b.c', instanceUrl: 'https://x', accessToken: 't' };
    vi.mocked(getTokens).mockResolvedValue(tokens as never);
    vi.mocked(askSalesforce).mockResolvedValue({ ok: false, code: 'NOT_FOUND' });
    vi.mocked(canUseSetupTools).mockResolvedValueOnce(true);
    await dispatchTool(agentCfg, ctx, 'ask_salesforce', { question: 'q' });
    expect(askSalesforce).toHaveBeenLastCalledWith(agentCfg, tokens, 'q', 'en', undefined, true);
    expect(canUseSetupTools).toHaveBeenLastCalledWith(agentCfg, tokens);
    expect(checkToolInput('ask_salesforce', { question: 'q', technical: true })).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
  });
  it('a role lookup that throws falls back to technical=false (R3)', async () => {
    const tokens = { userId: 'u1', instanceUrl: 'https://x', accessToken: 't' };
    vi.mocked(getTokens).mockResolvedValue(tokens as never);
    vi.mocked(askSalesforce).mockResolvedValue({ ok: false, code: 'NOT_FOUND' });
    vi.mocked(canUseSetupTools).mockRejectedValueOnce(new Error('users file unreadable'));
    expect(await dispatchTool(agentCfg, ctx, 'ask_salesforce', { question: 'q' })).toMatchObject({ ok: true });
    expect(askSalesforce).toHaveBeenLastCalledWith(agentCfg, tokens, 'q', 'en', undefined, false);
  });
  it('the final_answer tool allows 4 records for technical users only', () => {
    const cat = { records: { objects: { Account: { label: 'Account', fields: {} } } } } as never;
    const rec = (d: ReturnType<typeof toolDefs>) => {
      const t = d.find((x) => x.name === 'final_answer')!;
      return (t.inputSchema.properties as Record<string, { maxItems?: number; description?: string }>).records;
    };
    expect(rec(toolDefs(cat, { agent: true, technical: true }))).toMatchObject({ maxItems: 4, description: 'Lookup refs (q1..q4) to show as record tables' });
    expect(rec(toolDefs(cat, { agent: true }))).toMatchObject({ maxItems: 3, description: 'Lookup refs (q1..q3) to show as record tables' });
    expect(rec(toolDefs(cat, { agent: true, technical: false })).maxItems).toBe(3);
  });
  it('the ask_salesforce description mentions setup only for technical users; others are byte-identical', () => {
    const SETUP = 'also for Salesforce setup: object relationships, fields, validation rules, flows, Apex triggers, workflow rules, approval processes';
    const skills = { s: { name: 'S', whenToUse: 'w', instructions: 'i', reportIds: [], enabled: true } } as never;
    const cat = { records: { objects: { Order: { fields: ['Name'] } } }, skills } as never;
    const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
    // SHA-256 of the tool definitions at base f03a4b4.
    expect(sha(toolDefs(cat, { agent: true }))).toBe('b780279c55bca92440bf3a7b37150340c90eef5a62151f3a1b488ec5c06db07f');
    expect(sha(toolDefs(cat, { agent: true, technical: false }))).toBe('b780279c55bca92440bf3a7b37150340c90eef5a62151f3a1b488ec5c06db07f');
    expect(sha(toolDefs(cat, { agent: false }))).toBe('b2fe3110126fb322beb50d68ef638bba6fd51aa07c9499eee7495d34234761db');
    expect(sha(toolDefs(cat, { agent: false, technical: true }))).toBe('b2fe3110126fb322beb50d68ef638bba6fd51aa07c9499eee7495d34234761db');
    const d = toolDefs(cat, { agent: true, technical: true }).find((t) => t.name === 'ask_salesforce')!.description;
    expect(d).toContain(`about specific records, people, status or history; ${SETUP} (read-only`);
  });
  it('maps a thrown SESSION_EXPIRED, missing tokens and an unconfigured agent', async () => {
    vi.mocked(askSalesforce).mockRejectedValue(new AppError('SESSION_EXPIRED', 'x'));
    expect(await dispatchTool(agentCfg, ctx, 'ask_salesforce', { question: 'q' })).toMatchObject({ ok: false, code: 'SESSION_EXPIRED' });
    expect(askSalesforce).toHaveBeenCalledWith(agentCfg, expect.anything(), 'q', 'en', undefined, false);
    vi.mocked(getTokens).mockResolvedValue(null);
    expect(await dispatchTool(agentCfg, ctx, 'ask_salesforce', { question: 'q' })).toMatchObject({ ok: false, code: 'SESSION_EXPIRED' });
    vi.mocked(askSalesforce).mockClear();
    expect(await dispatchTool(cfg, ctx, 'ask_salesforce', { question: 'q' })).toMatchObject({ ok: false, code: 'INVALID_TOOL_INPUT' });
    expect(askSalesforce).not.toHaveBeenCalled();
  });
});
