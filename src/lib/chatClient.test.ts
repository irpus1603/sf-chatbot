import { describe, expect, it, vi } from 'vitest';
import { askQuestion } from './chatClient';
import type { ChatEvent } from '@/server/orchestrator';

const streamOf = (chunks: string[]) => {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(c) { chunks.forEach((x) => c.enqueue(enc.encode(x))); c.close(); },
  });
};

describe('askQuestion', () => {
  it('emits one event per NDJSON line, even when a line is split across chunks', async () => {
    const lines = [
      { type: 'step', step: 'finding' },
      { type: 'step', step: 'running', reportName: 'Revenue', period: 'THIS_YEAR' },
      { type: 'error', code: 'NO_DATA' },
    ];
    const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
    const cut = text.indexOf('running') + 3;
    const fetchFn = vi.fn(async () => new Response(streamOf([text.slice(0, cut), text.slice(cut)]))) as unknown as typeof fetch;
    const got: ChatEvent[] = [];
    await askQuestion('q', 'en', (e) => got.push(e), fetchFn);
    expect(got).toEqual(lines);
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/chat');
    expect(JSON.parse(init.body as string)).toEqual({ question: 'q', locale: 'en' });
  });
  it('maps a 401 to SESSION_EXPIRED', async () => {
    const fetchFn = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
    const got: ChatEvent[] = [];
    await askQuestion('q', 'id', (e) => got.push(e), fetchFn);
    expect(got).toEqual([{ type: 'error', code: 'SESSION_EXPIRED' }]);
  });
  it('maps a network failure and a server error to error codes', async () => {
    const got: ChatEvent[] = [];
    await askQuestion('q', 'en', (e) => got.push(e), (async () => { throw new Error('x'); }) as unknown as typeof fetch);
    await askQuestion('q', 'en', (e) => got.push(e), (async () => new Response('boom', { status: 500 })) as unknown as typeof fetch);
    expect(got.map((e) => e.type === 'error' && e.code)).toEqual(['SF_UNAVAILABLE', 'LLM_ERROR']);
  });
});
