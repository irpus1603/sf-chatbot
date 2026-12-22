// Client for the local Salesforce agent (agent/server.ts): POST /v1/ask with the user's session.
// The response is validated here; this module never imports the agent's own code.
import { z } from 'zod';
import type { Config } from '@/server/config';
import type { StoredTokens } from '@/server/auth/tokenStore';
import { withRefresh } from '@/server/sf/cli';
import { AppError } from '@/server/types';

export const AGENT_TIMEOUT_MS = 60_000;

const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const tableSchema = z.object({
  title: z.string().max(200),
  object: z.string().max(200),
  columns: z.array(z.object({ field: z.string().max(300), label: z.string().max(300), type: z.string().max(50) })).max(60),
  rows: z.array(z.array(cell).max(60)).max(50),
  truncated: z.boolean(),
  note: z.string().max(1000).optional(),
  kind: z.enum(['object_map', 'setup', 'journey']).optional(),
});
const diagramSchema = z.object({
  nodes: z.array(z.object({ id: z.string().max(200), label: z.string().max(200), center: z.literal(true).optional() })).max(30),
  edges: z.array(z.object({
    from: z.string().max(200), to: z.string().max(200), label: z.string().max(300), kind: z.enum(['lookup', 'master-detail']),
  })).max(200),
});
const jstr = z.string().max(120);
const journeySchema = z.object({
  process: jstr,
  status: z.enum(['Approved', 'Rejected', 'Pending', 'Removed']),
  plannedKnown: z.boolean(),
  steps: z.array(z.object({
    name: jstr,
    status: z.enum(['done', 'rejected', 'pending', 'removed', 'skipped', 'not_reached']),
    actors: z.array(jstr).max(5),
    date: jstr.nullable(),
    waitingDays: z.number().nullable(),
    conditional: z.boolean(),
  })).max(15),
  earlier: z.array(z.object({ attempt: z.number().nullable(), status: jstr, endedAt: jstr.nullable(), endedStep: jstr.nullable() })).max(4),
});
const FAIL_CODES = ['SESSION_EXPIRED', 'NO_ACCESS', 'NOT_FOUND', 'TIMEOUT', 'LLM_ERROR', 'SF_UNAVAILABLE', 'INVALID_INPUT', 'LLM_NOT_CONFIGURED'] as const;
const resultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    answer: z.string().max(2000),
    tables: z.array(tableSchema).max(20),
    sources: z.array(z.object({ object: z.string().max(200), fields: z.array(z.string().max(300)).max(100) })).max(50),
    diagram: diagramSchema.optional(),
    journey: journeySchema.optional(),
  }),
  z.object({ ok: z.literal(false), code: z.enum(FAIL_CODES), answer: z.string().max(2000).optional() }),
]);

export type AgentTable = z.infer<typeof tableSchema>;
export type AgentFailCode = (typeof FAIL_CODES)[number];
export type AgentResult = z.infer<typeof resultSchema>;

const UNAVAILABLE: AgentResult = { ok: false, code: 'SF_UNAVAILABLE' };

/**
 * Asks the agent one standalone question for this user. HTTP errors (400/401/413/500), a network
 * error, a timeout or a malformed body give SF_UNAVAILABLE. An expired session is refreshed and
 * retried once (withRefresh); a second expiry throws AppError('SESSION_EXPIRED').
 * timeoutMs (default and cap AGENT_TIMEOUT_MS) is the budget for the whole call, retry included.
 */
export async function askSalesforce(
  cfg: Config, tokens: StoredTokens, question: string, locale: 'en' | 'id', timeoutMs?: number, technical = false,
): Promise<AgentResult> {
  const { agentUrl, agentSecret } = cfg;
  if (!agentUrl || !agentSecret) return UNAVAILABLE;
  const url = `${agentUrl.replace(/\/+$/, '')}/v1/ask`;
  const budget = Math.min(AGENT_TIMEOUT_MS, timeoutMs ?? AGENT_TIMEOUT_MS);
  const endAt = Date.now() + budget;

  return withRefresh(cfg, tokens, async (c) => {
    const left = endAt - Date.now();
    if (left <= 0) return UNAVAILABLE;
    const result = await post(url, agentSecret, left, {
      userId: c.userId, instanceUrl: c.instanceUrl, accessToken: c.accessToken, locale, question, technical,
    });
    if (!result.ok && result.code === 'SESSION_EXPIRED') throw new AppError('SESSION_EXPIRED', 'Agent reported an expired session');
    return result;
  });
}

async function post(url: string, secret: string, timeoutMs: number, body: unknown): Promise<AgentResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal,
      redirect: 'error',
      cache: 'no-store',
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return UNAVAILABLE;
    }
    const parsed = resultSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  } finally {
    clearTimeout(timer);
  }
}

// ---- Admin settings (GET/PUT /v1/settings). Types and caps are declared here, not imported from agent/.
export const AGENT_SETTINGS_TIMEOUT_MS = 10_000;
export const SETTINGS_CAPS = { instructions: 4000, rules: 30, ruleName: 80, ruleText: 500, blockedFields: 100 } as const;

const settingsSchema = z.object({
  version: z.literal(1),
  instructions: z.string().max(SETTINGS_CAPS.instructions),
  rules: z.array(z.object({ name: z.string().max(SETTINGS_CAPS.ruleName), text: z.string().max(SETTINGS_CAPS.ruleText) })).max(SETTINGS_CAPS.rules),
  blockedFields: z.array(z.string().max(200)).max(SETTINGS_CAPS.blockedFields),
  updatedAt: z.number().optional(),
  updatedBy: z.string().max(100).optional(),
});
export type AgentSettingsView = z.infer<typeof settingsSchema>;

export type AgentSettingsReply =
  | { ok: true; settings: AgentSettingsView }
  | { ok: false; status: 400; code: string; message: string }
  | { ok: false; status: 500; code: 'SETTINGS_CORRUPT' }
  | { ok: false; status: 503; code: 'AGENT_UNAVAILABLE' };

const SETTINGS_UNAVAILABLE: AgentSettingsReply = { ok: false, status: 503, code: 'AGENT_UNAVAILABLE' };

/** Reads (GET) or saves (PUT, with the acting admin's id) the agent's settings. Never logs bodies. */
export async function agentSettingsCall(
  cfg: Config, method: 'GET' | 'PUT', put?: { actorUserId: string; settings: unknown },
): Promise<AgentSettingsReply> {
  const { agentUrl, agentSecret } = cfg;
  if (!agentUrl || !agentSecret) return SETTINGS_UNAVAILABLE;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), AGENT_SETTINGS_TIMEOUT_MS);
  try {
    const res = await fetch(`${agentUrl.replace(/\/+$/, '')}/v1/settings`, {
      method,
      headers: { Authorization: `Bearer ${agentSecret}`, ...(put ? { 'Content-Type': 'application/json' } : {}) },
      ...(put ? { body: JSON.stringify(put) } : {}),
      signal: ctl.signal,
      redirect: 'error',
      cache: 'no-store',
    });
    if (res.status === 200) {
      const parsed = settingsSchema.safeParse(await res.json());
      return parsed.success ? { ok: true, settings: parsed.data } : SETTINGS_UNAVAILABLE;
    }
    const body: unknown = await res.json().catch(() => null);
    const b = (body && typeof body === 'object' ? body : {}) as { code?: unknown; message?: unknown };
    if (res.status === 500 && b.code === 'SETTINGS_CORRUPT') return { ok: false, status: 500, code: 'SETTINGS_CORRUPT' };
    if (res.status === 400 && typeof b.code === 'string') {
      return { ok: false, status: 400, code: b.code.slice(0, 50), message: typeof b.message === 'string' ? b.message.slice(0, 300) : '' };
    }
    return SETTINGS_UNAVAILABLE;
  } catch {
    return SETTINGS_UNAVAILABLE;
  } finally {
    clearTimeout(timer);
  }
}
