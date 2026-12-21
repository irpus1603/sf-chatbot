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
});
const FAIL_CODES = ['SESSION_EXPIRED', 'NO_ACCESS', 'NOT_FOUND', 'TIMEOUT', 'LLM_ERROR', 'SF_UNAVAILABLE', 'INVALID_INPUT', 'LLM_NOT_CONFIGURED'] as const;
const resultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    answer: z.string().max(2000),
    tables: z.array(tableSchema).max(20),
    sources: z.array(z.object({ object: z.string().max(200), fields: z.array(z.string().max(300)).max(100) })).max(50),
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
 */
export async function askSalesforce(cfg: Config, tokens: StoredTokens, question: string, locale: 'en' | 'id'): Promise<AgentResult> {
  const { agentUrl, agentSecret } = cfg;
  if (!agentUrl || !agentSecret) return UNAVAILABLE;
  const url = `${agentUrl.replace(/\/+$/, '')}/v1/ask`;

  return withRefresh(cfg, tokens, async (c) => {
    const result = await post(url, agentSecret, {
      userId: c.userId, instanceUrl: c.instanceUrl, accessToken: c.accessToken, locale, question,
    });
    if (!result.ok && result.code === 'SESSION_EXPIRED') throw new AppError('SESSION_EXPIRED', 'Agent reported an expired session');
    return result;
  });
}

async function post(url: string, secret: string, body: unknown): Promise<AgentResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), AGENT_TIMEOUT_MS);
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
