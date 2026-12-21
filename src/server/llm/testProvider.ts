import { getProvider as realGetProvider, type LlmSelection } from './index';
import type { LlmProvider } from './types';

export type TestResult =
  | { ok: true }
  | { ok: false; reason: 'auth' | 'model' | 'timeout' | 'no_tools' | 'unreachable' | 'not_saved' | 'other' };

export const TEST_TIMEOUT_MS = 20_000;
const PING = { name: 'ping', description: 'Call this tool to confirm tool calling works.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } };

function statusOf(e: unknown): number | undefined {
  const o = e as { status?: unknown; detail?: { status?: unknown }; cause?: { status?: unknown } } | null;
  if (typeof o?.status === 'number') return o.status;
  if (typeof o?.detail?.status === 'number') return o.detail.status;
  // The SDK wraps errors thrown by an apiKey function; the status sits on the cause.
  if (typeof o?.cause?.status === 'number') return o.cause.status;
  return undefined;
}

/** One tool-calling round trip. The result is a fixed reason code; provider error text never leaves here. */
export async function testProvider(
  sel: LlmSelection,
  deps: { getProvider?: (s: LlmSelection) => LlmProvider; timeoutMs?: number } = {},
): Promise<TestResult> {
  const provider = (deps.getProvider ?? ((s: LlmSelection) => realGetProvider(s, { maxRetries: 0 })))(sel);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), deps.timeoutMs ?? TEST_TIMEOUT_MS); });
  try {
    const turn = await Promise.race([provider.complete([{ role: 'user', content: 'Call the ping tool.' }], [PING]), timeout]);
    if (turn === 'timeout') return { ok: false, reason: 'timeout' };
    return turn.toolCalls.some((c) => c.name === 'ping') ? { ok: true } : { ok: false, reason: 'no_tools' };
  } catch (e) {
    const s = statusOf(e);
    if (s === 401 || s === 403) return { ok: false, reason: 'auth' };
    if (s === 404) return { ok: false, reason: 'model' };
    return { ok: false, reason: s === undefined ? 'unreachable' : 'other' };
  } finally {
    clearTimeout(timer);
  }
}
