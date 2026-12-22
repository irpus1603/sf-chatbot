// The Salesforce agent's LLM loop: read-only tools, hard limits, and checks on the answer text.
import { createHash } from 'node:crypto';
import type { Config } from '@/server/config';
import { getProvider } from '@/server/llm';
import { resolveEffectiveSelection } from '@/server/llm/settings';
import { parseToolInput, type LlmMessage, type LlmProvider, type LlmToolCall, type LlmTurn } from '@/server/llm/types';
import type { ToolDef } from '@/server/tools/tools';
import { leaksNumbers } from '@/server/answer/numberLeak';
import { AppError, type UserCtx } from '@/server/types';
import { z } from 'zod';
import { scrubText } from './policy';
import { buildAgentPrompt } from './prompt';
import { readAgentSettings, type AgentSettings } from './settings';
import { createSfTools, type Table } from './sfTools';
import { buildDiagram, type Diagram } from './diagram';
import type { Journey } from './approvalJourney';

export type AskInput = { question: string; locale: 'en' | 'id'; technical?: boolean };
type FailCode = 'SESSION_EXPIRED' | 'NO_ACCESS' | 'NOT_FOUND' | 'TIMEOUT' | 'LLM_ERROR' | 'SF_UNAVAILABLE' | 'INVALID_INPUT' | 'LLM_NOT_CONFIGURED';
export type AgentResult =
  | { ok: true; answer: string; tables: Table[]; sources: { object: string; fields: string[] }[]; diagram?: Diagram; journey?: Journey }
  // `answer` is set only with NOT_FOUND: the model's own "nothing matched" text.
  | { ok: false; code: FailCode; answer?: string };
type Tools = ReturnType<typeof createSfTools>;
type Deps = { llm?: LlmProvider; tools?: Tools; settings?: AgentSettings; now?: () => number; onLlmMs?: (ms: number) => void };

export const MAX_TURNS = 8;
export const MAX_SF_CALLS = 6;
export const MAX_SF_CALLS_TECH = 8;
export const DEADLINE_MS = 45_000;
const MAX_QUESTION = 1000;
const MAX_TEXT = 1500;
const NUDGE = 'Use the tools. When you are done, call the answer tool.';
const LAST_TURN = 'Only the answer tool is available now. Answer now with what you have.';
const LIMIT = 'The Salesforce call limit was reached. Answer now with what you have.';
const REWRITE =
  'The text repeats a value from a currency, percent or number field. Rewrite the text without those numbers (the table shows them) and call answer again.';

// ---- Tool inputs (strict) and their JSON schemas for the LLM ----
const objName = z.string().min(1).max(80);
const fieldPath = z.string().min(1).max(200);
const OPERATORS = ['equals', 'notEqual', 'contains', 'greaterThan', 'lessThan', 'in'] as const;
const value = z.string().max(200);
const Schemas = {
  find_objects: z.strictObject({ text: z.string().max(100) }),
  describe_object: z.strictObject({ object: objName }),
  search: z.strictObject({ text: z.string().min(2).max(100), objects: z.array(objName).min(1).max(5).optional() }),
  query: z.strictObject({
    object: objName,
    fields: z.array(fieldPath).min(1).max(30),
    filters: z.array(z.strictObject({ field: fieldPath, operator: z.enum(OPERATORS), value: z.union([value, z.array(value).min(1).max(20)]) })).max(10).optional(),
    order_by: z.strictObject({ field: fieldPath, direction: z.enum(['asc', 'desc']) }).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  history: z.strictObject({ object: objName, record_id: z.string().regex(/^[a-zA-Z0-9]{15,18}$/) }),
  approval_journey: z.strictObject({ object: objName, record_id: z.string().regex(/^[a-zA-Z0-9]{15,18}$/) }),
};
// Only offered to, and accepted from, technical users.
const KINDS = ['validation_rules', 'flows', 'triggers', 'workflow_rules', 'approvals'] as const;
const DETAIL_KINDS = ['validation_rule', 'flow', 'trigger'] as const;
const SETUP_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
const SetupSchemas = {
  object_map: z.strictObject({ object: objName }),
  automation: z.strictObject({ object: objName, kinds: z.array(z.enum(KINDS)).min(1).max(5).optional() }),
  automation_detail: z.strictObject({ kind: z.enum(DETAIL_KINDS), object: objName, name: z.string().regex(SETUP_NAME_RE) }),
};
const schemaFor = (name: string, technical: boolean): z.ZodType | undefined =>
  Object.hasOwn(Schemas, name) ? Schemas[name as keyof typeof Schemas]
  : technical && Object.hasOwn(SetupSchemas, name) ? SetupSchemas[name as keyof typeof SetupSchemas]
  : undefined;
const AnswerSchema = z.strictObject({ text: z.string().max(MAX_TEXT), tables: z.array(z.string().max(10)).max(20).default([]) });
type SfToolName = keyof typeof Schemas | keyof typeof SetupSchemas;

const str = (maxLength: number, description?: string) => ({ type: 'string', maxLength, ...(description ? { description } : {}) });
const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const TOOL_DEFS: ToolDef[] = [
  {
    name: 'find_objects',
    description: 'List Salesforce objects the user can query whose API name or label contains the text (at most 20).',
    inputSchema: obj({ text: str(100) }, ['text']),
  },
  {
    name: 'describe_object',
    description: 'Readable fields of one object: name, label, type, references, filterable, sortable. Personal-data fields are removed.',
    inputSchema: obj({ object: str(80, 'Object API name, e.g. Order') }, ['object']),
  },
  {
    name: 'search',
    description: 'Find records by a number or name across objects (default Order, Account, Quote, Opportunity). Returns Id and name per record, at most 10 per object.',
    inputSchema: obj({ text: { type: 'string', minLength: 2, maxLength: 100 }, objects: { type: 'array', items: str(80), minItems: 1, maxItems: 5 } }, ['text']),
  },
  {
    name: 'query',
    description: 'Read records of one object. Fields may be relationship paths of at most 2 hops (e.g. Account.Owner.Name). At most 50 rows (default 10). No totals or counts.',
    inputSchema: obj(
      {
        object: str(80),
        fields: { type: 'array', items: str(200), minItems: 1, maxItems: 30 },
        filters: {
          type: 'array', maxItems: 10,
          items: obj({
            field: str(200),
            operator: { type: 'string', enum: [...OPERATORS] },
            value: { anyOf: [str(200), { type: 'array', items: str(200), minItems: 1, maxItems: 20 }], description: 'An array only with operator "in"' },
          }, ['field', 'operator', 'value']),
        },
        order_by: obj({ field: str(200), direction: { type: 'string', enum: ['asc', 'desc'] } }, ['field', 'direction']),
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      ['object', 'fields'],
    ),
  },
  {
    name: 'history',
    description: 'Field changes for one record, newest first (at most 20).',
    inputSchema: obj({ object: str(80), record_id: { type: 'string', pattern: '^[a-zA-Z0-9]{15,18}$' } }, ['object', 'record_id']),
  },
  {
    name: 'approval_journey',
    description: 'Approval process status and history of one record: steps done, in progress and still to come, who approved and who must approve, as a journey.',
    inputSchema: obj({ object: str(80), record_id: { type: 'string', pattern: '^[a-zA-Z0-9]{15,18}$' } }, ['object', 'record_id']),
  },
];
const SETUP_DEFS: ToolDef[] = [
  {
    name: 'object_map',
    description: 'How one object links to others: outgoing and incoming relationships, as one table.',
    inputSchema: obj({ object: str(80, 'Object API name, e.g. Order') }, ['object']),
  },
  {
    name: 'automation',
    description: 'What runs on one object: validation rules, flows, triggers, workflow rules, approval processes (at most 30 each), one table per kind that has any (one Kind/Count summary when none has). Names only, no formulas.',
    inputSchema: obj({ object: str(80), kinds: { type: 'array', items: { type: 'string', enum: [...KINDS] }, minItems: 1, maxItems: 5 } }, ['object']),
  },
  {
    name: 'automation_detail',
    description: 'Detail of one validation rule, flow or trigger of an object, by exact name as shown by automation.',
    inputSchema: obj({ kind: { type: 'string', enum: [...DETAIL_KINDS] }, object: str(80), name: { type: 'string', pattern: SETUP_NAME_RE.source, maxLength: 80 } }, ['kind', 'object', 'name']),
  },
];
const ANSWER_DEF: ToolDef = {
  name: 'answer',
  description: 'Finish: a short text for the user and the refs (t1, t2, ...) of the tables to show. Never write currency, percent or number values in the text.',
  inputSchema: obj({ text: str(MAX_TEXT), tables: { type: 'array', items: str(10), maxItems: 20 } }, ['text', 'tables']),
};
const ALL_DEFS = [...TOOL_DEFS, ANSWER_DEF];
const ALL_DEFS_TECH = [...TOOL_DEFS, ...SETUP_DEFS, ANSWER_DEF];

// ---- Loop ----
class Deadline extends Error {}
class Fatal extends Error {
  constructor(public code: FailCode) { super(code); }
}
type ToolResult = Record<string, unknown>;
const toolErr = (code: string, error: string): ToolResult => ({ ok: false, code, error });
// Salesforce rejected a well-formed call (bad field, type, operator or search): the LLM can fix it.
// cli.ts puts the Salesforce error code in AppError.detail.code. The message never echoes the query.
const REJECTED = /^(?:MALFORMED_(?:QUERY|SEARCH)|INVALID_(?!SESSION_ID$)[A-Z_]+)$/;
const QUERY_REJECTED = 'Salesforce rejected this call (unknown field, wrong type or bad filter). Check the object with describe_object and try again.';
const rejectedBySf = (e: AppError): boolean => {
  const code = (e.detail as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && REJECTED.test(code);
};
const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ').slice(0, 500);

export async function askAgent(cfg: Config, ctx: UserCtx, input: AskInput, deps: Deps = {}): Promise<AgentResult> {
  const now = deps.now ?? Date.now;
  const deadlineAt = now() + DEADLINE_MS;
  const fail = (code: FailCode): AgentResult => ({ ok: false, code });
  const technical = !!input?.technical;
  const maxCalls = technical ? MAX_SF_CALLS_TECH : MAX_SF_CALLS;

  const question = typeof input?.question === 'string' ? input.question : '';
  if (!question.trim() || question.length > MAX_QUESTION || (input.locale !== 'en' && input.locale !== 'id')) return fail('INVALID_INPUT');

  let llm = deps.llm;
  if (!llm) {
    let sel;
    try {
      sel = await resolveEffectiveSelection(cfg);
    } catch {
      return fail('LLM_ERROR');
    }
    if (!sel) return fail('LLM_NOT_CONFIGURED');
    try {
      llm = getProvider(sel);
    } catch {
      return fail('LLM_ERROR');
    }
  }
  // A corrupt settings file is not an expected failure: it throws (SETTINGS_CORRUPT) for the server to report.
  const settings = deps.settings ?? (await readAgentSettings(cfg));
  const tools =
    deps.tools ??
    createSfTools(cfg, ctx, {
      cacheKey: createHash('sha256').update(`${ctx.instanceUrl}\n${ctx.accessToken}`).digest('hex'),
      extra: new Set(settings.blockedFields),
    });

  // Starts a call (never after the deadline) and waits for it; a result that arrives late is ignored.
  async function wait<T>(start: () => Promise<T>): Promise<T> {
    if (deadlineAt - now() <= 0) throw new Deadline();
    const p = Promise.resolve().then(start);
    p.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Deadline()), Math.max(0, deadlineAt - now())); });
    try {
      const v = await Promise.race([p, late]);
      if (deadlineAt - now() <= 0) throw new Deadline();
      return v;
    } finally {
      clearTimeout(timer);
    }
  }
  async function complete(defs: ToolDef[]): Promise<LlmTurn> {
    const t0 = Date.now();
    try {
      return await wait(() => llm!.complete(messages, defs));
    } catch (e) {
      if (e instanceof Deadline) throw e;
      throw new Fatal('LLM_ERROR');
    } finally {
      deps.onLlmMs?.(Date.now() - t0);
    }
  }

  const messages: LlmMessage[] = [
    { role: 'system', content: buildAgentPrompt(input.locale, settings, { technical }) },
    { role: 'user', content: question },
  ];
  const fetched: Table[] = []; // ref tN is fetched[N-1]
  let sawEmpty = false; // a search or query came back with zero rows
  const journeys = new Map<Table, Journey>(); // journey of each approval_journey table, kept out of tool messages
  const addTable = (t: Table) => {
    fetched.push(t);
    return { ref: `t${fetched.length}`, untrusted_data: t };
  };
  const toolMsg = (c: LlmToolCall, out: ToolResult): LlmMessage => ({ role: 'tool', toolCallId: c.id, name: c.name, content: JSON.stringify(out) });

  async function exec(name: SfToolName, data: any): Promise<ToolResult> {
    switch (name) {
      case 'find_objects':
        return { ok: true, untrusted_data: await wait(() => tools.findObjects(data.text)) };
      case 'describe_object':
        return { ok: true, untrusted_data: await wait(() => tools.describe(data.object, technical ? { technical: true } : undefined)) };
      case 'search': {
        const ts = await wait(() => tools.search(data.text, data.objects));
        if (!ts.length) sawEmpty = true;
        return { ok: true, tables: ts.map(addTable), ...(ts.length ? {} : { note: 'No records matched.' }) };
      }
      case 'query': {
        const t = await wait(() => tools.query(data));
        if (!t.rows.length) sawEmpty = true;
        return { ok: true, ...addTable(t) };
      }
      case 'history':
        return { ok: true, ...addTable(await wait(() => tools.history(data.object, data.record_id))) };
      case 'approval_journey': {
        const r = await wait(() => tools.journey(data.object, data.record_id));
        journeys.set(r.table, r.journey);
        return { ok: true, ...addTable(r.table) };
      }
      case 'object_map':
        return { ok: true, ...addTable(await wait(() => tools.objectMap(data.object))) };
      case 'automation':
        return { ok: true, tables: (await wait(() => tools.automation(data.object, data.kinds))).map(addTable) };
      case 'automation_detail':
        return { ok: true, ...addTable(await wait(() => tools.automationDetail(data.kind, data.object, data.name))) };
    }
  }

  async function runTool(c: LlmToolCall): Promise<ToolResult> {
    const schema = schemaFor(c.name, technical);
    if (!schema) return toolErr('INVALID_TOOL_INPUT', 'Unknown tool');
    const name = c.name as SfToolName;
    const parsed = schema.safeParse(parseToolInput(c.input));
    if (!parsed.success) return toolErr('INVALID_TOOL_INPUT', issues(parsed.error));
    if (tools.calls() >= maxCalls) return toolErr('LIMIT_REACHED', LIMIT);
    try {
      return await exec(name, parsed.data);
    } catch (e) {
      if (e instanceof Deadline) throw e;
      // Not an AppError: a bug, not a Salesforce answer. Rethrown so the server logs it (name only) and answers SF_UNAVAILABLE.
      if (!(e instanceof AppError)) throw e;
      // Ruling J: one unreadable object should not end the question.
      if (e.code === 'INVALID_TOOL_INPUT' || e.code === 'NO_DATA' || e.code === 'NO_ACCESS') return toolErr(e.code, e.message);
      if (e.code === 'SESSION_EXPIRED') throw new Fatal(e.code);
      if (rejectedBySf(e)) return toolErr('INVALID_TOOL_INPUT', QUERY_REJECTED);
      throw new Fatal('SF_UNAVAILABLE');
    }
  }

  function finish(text: string, refs: string[]): AgentResult {
    const picked: Table[] = [];
    for (const r of refs) {
      const m = /^t([1-9]\d*)$/.exec(r);
      const t = m ? fetched[Number(m[1]) - 1] : undefined;
      if (t && !picked.includes(t)) picked.push(t);
    }
    // NOT_FOUND only when nothing in the run found data.
    if (!picked.length && sawEmpty && !fetched.some((t) => t.rows.length > 0)) return { ok: false, code: 'NOT_FOUND', answer: text };
    const diagram = buildDiagram(picked);
    const jt = picked.find((t) => t.kind === 'journey' && journeys.has(t));
    const journey = jt && journeys.get(jt);
    return {
      ok: true, answer: text, tables: picked, sources: picked.map((t) => ({ object: t.object, fields: t.columns.map((c) => c.field) })),
      ...(diagram ? { diagram } : {}),
      ...(journey ? { journey } : {}),
    };
  }

  // Scrubs the text and checks it for numbers from numeric cells; one rewrite turn, then the text is dropped.
  async function finalize(c: LlmToolCall, ans: z.infer<typeof AnswerSchema>, rest: LlmToolCall[]): Promise<AgentResult> {
    const text = scrubText(ans.text);
    // Checked against every table fetched, not only the returned ones: a value must not leave Salesforce in text.
    if (!leaksNumbers(text, fetched)) return finish(text, ans.tables);
    messages.push(toolMsg(c, toolErr('INVALID_TOOL_INPUT', REWRITE)));
    for (const x of rest) messages.push(toolMsg(x, toolErr('INVALID_TOOL_INPUT', 'Only one answer is used.')));
    let reply: LlmTurn | null = null;
    try {
      reply = await complete([ANSWER_DEF]);
    } catch (e) {
      if (e instanceof Deadline) throw e;
    }
    const c2 = reply?.toolCalls.find((x) => x.name === 'answer');
    const p2 = c2 ? AnswerSchema.safeParse(parseToolInput(c2.input)) : null;
    if (!p2?.success) return finish('', ans.tables);
    const text2 = scrubText(p2.data.text);
    return finish(leaksNumbers(text2, fetched) ? '' : text2, p2.data.tables);
  }

  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const last = turn === MAX_TURNS - 1;
      const reply = await complete(last ? [ANSWER_DEF] : technical ? ALL_DEFS_TECH : ALL_DEFS);
      if (!reply.toolCalls.length) {
        if (reply.text) messages.push({ role: 'assistant', content: reply.text });
        messages.push({ role: 'user', content: NUDGE });
        continue;
      }
      messages.push({ role: 'assistant', toolCalls: reply.toolCalls });
      const answers = reply.toolCalls.filter((c) => c.name === 'answer');
      for (const c of reply.toolCalls.filter((x) => x.name !== 'answer')) {
        messages.push(toolMsg(c, last ? toolErr('INVALID_TOOL_INPUT', LAST_TURN) : await runTool(c)));
      }
      for (let i = 0; i < answers.length; i++) {
        const parsed = AnswerSchema.safeParse(parseToolInput(answers[i].input));
        if (parsed.success) return await finalize(answers[i], parsed.data, answers.slice(i + 1));
        messages.push(toolMsg(answers[i], toolErr('INVALID_TOOL_INPUT', issues(parsed.error))));
      }
    }
    return fail('LLM_ERROR');
  } catch (e) {
    if (e instanceof Deadline) return fail('TIMEOUT');
    if (e instanceof Fatal) return fail(e.code);
    throw e;
  }
}
