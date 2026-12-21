import type { ChatEvent } from '@/server/orchestrator';
import type { ErrorCode } from '@/server/types';

import type { ProviderId } from '@/lib/providers';

/* What /api/chat streams: the orchestrator's events, with the model added to the answer. */
export type ClientEvent = Exclude<ChatEvent, { type: 'answer' }> | { type: 'conversation'; id: string; title: string } | (Extract<ChatEvent, { type: 'answer' }> & { model?: { provider: ProviderId; model: string } });

const CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'NO_MATCH', 'NO_DATA', 'NO_ACCESS', 'SESSION_EXPIRED', 'SF_UNAVAILABLE', 'LLM_ERROR', 'LLM_NOT_CONFIGURED', 'INVALID_TOOL_INPUT', 'AUTH_ERROR', 'CHAT_FULL',
]);

// A known error code from a JSON error body ({ code }), else LLM_ERROR. Only codes are read, never text.
async function codeOf(res: Response): Promise<ErrorCode> {
  const code = await res.json().then((b: { code?: unknown }) => b?.code, () => undefined);
  return typeof code === 'string' && CODES.has(code) ? (code as ErrorCode) : 'LLM_ERROR';
}

// Known event shapes only; anything else (a newer server's event) is ignored.
function isKnownEvent(e: unknown): e is ClientEvent {
  if (typeof e !== 'object' || e === null) return false;
  const o = e as Record<string, unknown>;
  if (o.type === 'conversation') return typeof o.id === 'string' && typeof o.title === 'string';
  if (o.type === 'answer') return typeof o.answer === 'object' && o.answer !== null;
  if (o.type === 'clarify') {
    return (o.reason === 'ambiguous' || o.reason === 'not_available') && typeof o.question === 'string'
      && Array.isArray(o.choices) && o.choices.every((c) => typeof c === 'string');
  }
  if (o.type === 'reply') return typeof o.text === 'string';
  if (o.type === 'error') return typeof o.code === 'string';
  if (o.type !== 'step') return false;
  if (o.step === 'lookup') return typeof o.object === 'string';
  return o.step === 'finding' || o.step === 'running' || o.step === 'thinking' || o.step === 'agent';
}

/* Sends one question and reads the NDJSON stream, one ChatEvent per line. A 401 means the
   session is gone. Other failures use the body's error code when it is a known one, so the UI
   never shows server text. */
export async function askQuestion(
  question: string,
  locale: 'en' | 'id',
  onEvent: (e: ClientEvent) => void,
  opts: { conversationId?: string; fetchFn?: typeof fetch } | typeof fetch = {},
): Promise<void> {
  const o = typeof opts === 'function' ? { fetchFn: opts } : opts;
  const fetchFn = o.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await fetchFn('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question, locale, ...(o.conversationId ? { conversationId: o.conversationId } : {}) }),
    });
  } catch {
    onEvent({ type: 'error', code: 'SF_UNAVAILABLE' });
    return;
  }
  if (res.status === 401) { onEvent({ type: 'error', code: 'SESSION_EXPIRED' }); return; }
  if (!res.ok) { onEvent({ type: 'error', code: await codeOf(res) }); return; }
  if (!res.body) { onEvent({ type: 'error', code: 'LLM_ERROR' }); return; }

  const emit = (line: string) => {
    if (!line.trim()) return;
    let e: unknown;
    try { e = JSON.parse(line); } catch { return; /* skip a malformed line */ }
    if (isKnownEvent(e)) onEvent(e);
  };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      lines.forEach(emit);
    }
    buffer += decoder.decode();
    emit(buffer);
  } catch {
    onEvent({ type: 'error', code: 'LLM_ERROR' });
  }
}
