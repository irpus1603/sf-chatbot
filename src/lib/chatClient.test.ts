import { describe, expect, it, vi } from 'vitest';
import { askQuestion, type ClientEvent } from './chatClient';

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
      { type: 'step', step: 'running', reportName: 'Revenue' },
      { type: 'error', code: 'NO_DATA' },
    ];
    const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
    const cut = text.indexOf('running') + 3;
    const fetchFn = vi.fn(async () => new Response(streamOf([text.slice(0, cut), text.slice(cut)]))) as unknown as typeof fetch;
    const got: ClientEvent[] = [];
    await askQuestion('q', 'en', (e) => got.push(e), fetchFn);
    expect(got).toEqual(lines);
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/chat');
    expect(JSON.parse(init.body as string)).toEqual({ question: 'q', locale: 'en' });
  });
  it('passes lookup and thinking steps and ignores unknown events', async () => {
    const known = [
      { type: 'step', step: 'running', reportName: 'R', ref: 'a' },
      { type: 'step', step: 'lookup', object: 'Opportunity' },
      { type: 'step', step: 'thinking' },
      { type: 'step', step: 'agent' },
    ];
    const lines = [...known, { type: 'mystery' }, { type: 'step', step: 'future' }, { type: 'step', step: 'lookup' }, null, 5];
    const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
    const fetchFn = (async () => new Response(streamOf([text]))) as unknown as typeof fetch;
    const got: ClientEvent[] = [];
    await askQuestion('q', 'en', (e) => got.push(e), fetchFn);
    expect(got).toEqual(known);
  });
  it('maps a 401 to SESSION_EXPIRED', async () => {
    const fetchFn = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
    const got: ClientEvent[] = [];
    await askQuestion('q', 'id', (e) => got.push(e), fetchFn);
    expect(got).toEqual([{ type: 'error', code: 'SESSION_EXPIRED' }]);
  });
  it('maps a network failure and a server error to error codes', async () => {
    const got: ClientEvent[] = [];
    await askQuestion('q', 'en', (e) => got.push(e), (async () => { throw new Error('x'); }) as unknown as typeof fetch);
    await askQuestion('q', 'en', (e) => got.push(e), (async () => new Response('boom', { status: 500 })) as unknown as typeof fetch);
    expect(got.map((e) => e.type === 'error' && e.code)).toEqual(['SF_UNAVAILABLE', 'LLM_ERROR']);
  });
  it('uses the code from a JSON error body when present', async () => {
    const got: ClientEvent[] = [];
    const res = (status: number, body: unknown) =>
      (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    await askQuestion('q', 'en', (e) => got.push(e), res(502, { code: 'SF_UNAVAILABLE' }));
    await askQuestion('q', 'en', (e) => got.push(e), res(400, { code: 'INVALID_TOOL_INPUT' }));
    await askQuestion('q', 'en', (e) => got.push(e), res(502, { code: 'AUTH_ERROR' }));
    await askQuestion('q', 'en', (e) => got.push(e), res(500, { code: 'Some server text' }));
    await askQuestion('q', 'en', (e) => got.push(e), res(401, { code: 'NO_DATA' }));
    expect(got.map((e) => e.type === 'error' && e.code)).toEqual(['SF_UNAVAILABLE', 'INVALID_TOOL_INPUT', 'AUTH_ERROR', 'LLM_ERROR', 'SESSION_EXPIRED']);
  });
  it('passes a conversation event, sends conversationId, and ignores a malformed one', async () => {
    const good = { type: 'conversation', id: 'abc', title: 'T' };
    const text = [good, { type: 'conversation', id: 1, title: 'T' }, { type: 'conversation', id: 'x' }].map((l) => JSON.stringify(l)).join('\n') + '\n';
    const fetchFn = vi.fn(async () => new Response(streamOf([text]))) as unknown as typeof fetch;
    const got: unknown[] = [];
    await askQuestion('q', 'en', (e) => got.push(e), { conversationId: 'abc', fetchFn });
    expect(got).toEqual([good]);
    const [, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ question: 'q', locale: 'en', conversationId: 'abc' });
  });
  it('passes a well-formed clarify event and ignores malformed ones', async () => {
    const good = { type: 'clarify', reason: 'not_available', question: 'Which?', choices: ['a', 'b'] };
    const bad = [{ ...good, reason: 'x' }, { ...good, question: 1 }, { ...good, choices: 'a' }, { ...good, choices: [1] }, { type: 'clarify' }];
    const text = [good, ...bad].map((l) => JSON.stringify(l)).join('\n') + '\n';
    const got: unknown[] = [];
    await askQuestion('q', 'en', (e) => got.push(e), { fetchFn: (async () => new Response(streamOf([text]))) as unknown as typeof fetch });
    expect(got).toEqual([good]);
  });
  it('passes a well-formed reply event and ignores malformed ones', async () => {
    const good = { type: 'reply', text: 'Hi!' };
    const text = [good, { type: 'reply' }, { type: 'reply', text: 5 }].map((l) => JSON.stringify(l)).join('\n') + '\n';
    const got: unknown[] = [];
    await askQuestion('q', 'en', (e) => got.push(e), { fetchFn: (async () => new Response(streamOf([text]))) as unknown as typeof fetch });
    expect(got).toEqual([good]);
  });
  it('maps a CHAT_FULL error body to its code', async () => {
    const got: ClientEvent[] = [];
    await askQuestion('q', 'en', (e) => got.push(e), { fetchFn: (async () => new Response(JSON.stringify({ code: 'CHAT_FULL' }), { status: 400 })) as unknown as typeof fetch });
    expect(got).toEqual([{ type: 'error', code: 'CHAT_FULL' }]);
  });
});
