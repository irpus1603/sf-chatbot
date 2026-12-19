import type { ChatEvent } from '@/server/orchestrator';

export { getRecent, pushRecent } from './recent';

/* Sends one question and reads the NDJSON stream, one ChatEvent per line. A 401 means the
   session is gone. Any other failure becomes a generic code so the UI never shows server text. */
export async function askQuestion(
  question: string,
  locale: 'en' | 'id',
  onEvent: (e: ChatEvent) => void,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  let res: Response;
  try {
    res = await fetchFn('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question, locale }),
    });
  } catch {
    onEvent({ type: 'error', code: 'SF_UNAVAILABLE' });
    return;
  }
  if (res.status === 401) { onEvent({ type: 'error', code: 'SESSION_EXPIRED' }); return; }
  if (!res.ok || !res.body) { onEvent({ type: 'error', code: 'LLM_ERROR' }); return; }

  const emit = (line: string) => {
    if (!line.trim()) return;
    try { onEvent(JSON.parse(line) as ChatEvent); } catch { /* skip a malformed line */ }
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
