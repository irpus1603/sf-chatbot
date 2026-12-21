import { describe, expect, it } from 'vitest';
import { AppError } from '../types';
import { getProvider, isCompleteSelection, type LlmMessage, type LlmSelection, type ProviderId } from './index';

const tools = [{ name: 'get_report', description: 'd', inputSchema: { type: 'object', properties: { report_id: { type: 'string' } } } }];
const cfg = (p: ProviderId, extra: Partial<LlmSelection> = {}): LlmSelection => ({ provider: p, model: 'm-1', apiKey: 'SECRET-KEY', ...extra });

function fakeOpenAi(response: unknown, record: { args?: unknown[]; reqs: any[] }) {
  return class {
    constructor(...a: unknown[]) { record.args = a; }
    chat = { completions: { create: async (r: unknown) => { record.reqs.push(r); if (response instanceof Error) throw response; return response; } } };
  };
}
function fakeAnthropic(response: unknown, record: { args?: unknown[]; reqs: any[] }) {
  return class {
    constructor(...a: unknown[]) { record.args = a; }
    messages = { create: async (r: unknown) => { record.reqs.push(r); if (response instanceof Error) throw response; return response; } };
  };
}

const convo: LlmMessage[] = [
  { role: 'system', content: 'sys1' },
  { role: 'system', content: 'sys2' },
  { role: 'user', content: 'hi' },
  { role: 'assistant', toolCalls: [{ id: 'a', name: 'get_report', input: { report_id: 'x' } }, { id: 'b', name: 'get_report', input: { report_id: 'y' } }] },
  { role: 'tool', toolCallId: 'a', name: 'get_report', content: '{"r":1}' },
  { role: 'tool', toolCallId: 'b', name: 'get_report', content: '{"r":2}' },
];

describe('OpenAI adapter', () => {
  it('maps request and response', async () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    const resp = { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_report', arguments: '{"report_id":"x"}' } }] } }] };
    const p = getProvider(cfg('openai'), { openai: fakeOpenAi(resp, rec) });
    const turn = await p.complete(convo, tools);
    const req = rec.reqs[0];
    expect(req.model).toBe('m-1');
    expect(req.temperature).toBe(0);
    expect(req.tools[0]).toEqual({ type: 'function', function: { name: 'get_report', description: 'd', parameters: tools[0].inputSchema } });
    expect(req.messages[3]).toEqual({ role: 'assistant', content: null, tool_calls: [
      { id: 'a', type: 'function', function: { name: 'get_report', arguments: '{"report_id":"x"}' } },
      { id: 'b', type: 'function', function: { name: 'get_report', arguments: '{"report_id":"y"}' } },
    ] });
    expect(req.messages[4]).toEqual({ role: 'tool', tool_call_id: 'a', content: '{"r":1}' });
    expect(turn).toEqual({ text: null, toolCalls: [{ id: 'c1', name: 'get_report', input: { report_id: 'x' } }] });
  });

  it('keeps a tool call extra_content (Gemini thought signature) and sends it back unchanged', async () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    const extra = { google: { thought_signature: 'SIG123' } };
    const resp = { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_report', arguments: '{}' }, extra_content: extra }] } }] };
    const p = getProvider(cfg('openai'), { openai: fakeOpenAi(resp, rec) });
    const turn = await p.complete([{ role: 'user', content: 'q' }], tools);
    expect(turn.toolCalls[0].extra).toEqual(extra);
    await p.complete([{ role: 'user', content: 'q' }, { role: 'assistant', toolCalls: turn.toolCalls }, { role: 'tool', toolCallId: 'c1', name: 'get_report', content: '{}' }], tools);
    expect(rec.reqs[1].messages[1].tool_calls[0]).toEqual({ id: 'c1', type: 'function', function: { name: 'get_report', arguments: '{}' }, extra_content: extra });
  });

  it('flags invalid JSON arguments instead of throwing, and returns text', async () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    const resp = { choices: [{ message: { content: 'ok', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_report', arguments: '{bad' } }] } }] };
    const turn = await getProvider(cfg('openai'), { openai: fakeOpenAi(resp, rec) }).complete([{ role: 'user', content: 'q' }], tools);
    expect(turn.text).toBe('ok');
    expect(turn.toolCalls[0].input).toEqual({ __invalid_json: true });
  });

  it('constructs client with timeout/retries and no baseURL for openai', () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    getProvider(cfg('openai'), { openai: fakeOpenAi({}, rec) });
    expect(rec.args).toEqual([{ apiKey: 'SECRET-KEY', timeout: 60_000, maxRetries: 2 }]);
  });

  it('F9: maxRetries can be overridden (used by the Test call only)', () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    getProvider(cfg('openai'), { openai: fakeOpenAi({}, rec), maxRetries: 0 });
    expect(rec.args).toEqual([{ apiKey: 'SECRET-KEY', timeout: 60_000, maxRetries: 0 }]);
  });

  it('sahabat uses the self-hosted Sahabat baseURL', () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    getProvider(cfg('sahabat'), { openai: fakeOpenAi({}, rec) });
    expect(rec.args).toEqual([{ apiKey: 'SECRET-KEY', timeout: 60_000, maxRetries: 2, baseURL: 'https://sahabat.signalhub.id/v1' }]);
  });

  it('deepseek uses the DeepSeek baseURL', () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    getProvider(cfg('deepseek'), { openai: fakeOpenAi({}, rec) });
    expect(rec.args).toEqual([{ apiKey: 'SECRET-KEY', timeout: 60_000, maxRetries: 2, baseURL: 'https://api.deepseek.com' }]);
  });

  it('gemini uses the Gemini OpenAI-compatible baseURL', () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    getProvider(cfg('gemini'), { openai: fakeOpenAi({}, rec) });
    expect(rec.args).toEqual([{ apiKey: 'SECRET-KEY', timeout: 60_000, maxRetries: 2, baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' }]);
  });

  it('custom uses the given baseURL and sends "none" for an empty key', () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    getProvider(cfg('custom', { apiKey: '', baseUrl: 'http://10.0.0.5:8000/v1' }), { openai: fakeOpenAi({}, rec) });
    expect(rec.args).toEqual([{ apiKey: 'none', timeout: 60_000, maxRetries: 2, baseURL: 'http://10.0.0.5:8000/v1' }]);
  });

  it('anthropic client gets the apiKey', () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    getProvider(cfg('anthropic'), { anthropic: fakeAnthropic({}, rec) });
    expect((rec.args![0] as { apiKey: string }).apiKey).toBe('SECRET-KEY');
  });

  it('maps SDK errors to a safe LLM_ERROR', async () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    const err = Object.assign(new Error('bad key SECRET-KEY body'), { status: 401 });
    const p = getProvider(cfg('openai'), { openai: fakeOpenAi(err, rec) });
    const e = await p.complete(convo, tools).catch((x) => x);
    expect(e).toBeInstanceOf(AppError);
    expect(e.code).toBe('LLM_ERROR');
    expect(e.message).toBe('The AI service is unavailable');
    expect(e.detail).toEqual({ status: 401 });
    expect(JSON.stringify(e.detail)).not.toContain('SECRET');
  });
});

describe('Anthropic adapter', () => {
  it('maps request and response', async () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    const resp = { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }, { type: 'tool_use', id: 'tu1', name: 'get_report', input: { report_id: 'x' } }] };
    const turn = await getProvider(cfg('anthropic'), { anthropic: fakeAnthropic(resp, rec) }).complete(convo, tools);
    const req = rec.reqs[0];
    expect(req.system).toBe('sys1\n\nsys2');
    expect(req.max_tokens).toBe(2048);
    expect(req.temperature).toBe(0);
    expect(req.tools[0]).toEqual({ name: 'get_report', description: 'd', input_schema: tools[0].inputSchema });
    expect(req.messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [
        { type: 'tool_use', id: 'a', name: 'get_report', input: { report_id: 'x' } },
        { type: 'tool_use', id: 'b', name: 'get_report', input: { report_id: 'y' } },
      ] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'a', content: '{"r":1}' },
        { type: 'tool_result', tool_use_id: 'b', content: '{"r":2}' },
      ] },
    ]);
    expect(turn).toEqual({ text: 'ab', toolCalls: [{ id: 'tu1', name: 'get_report', input: { report_id: 'x' } }] });
  });

  it('a user message right after tool results joins the same user turn', async () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    await getProvider(cfg('anthropic'), { anthropic: fakeAnthropic({ content: [] }, rec) }).complete([
      { role: 'user', content: 'q' },
      { role: 'assistant', toolCalls: [{ id: 'a', name: 'get_report', input: {} }] },
      { role: 'tool', toolCallId: 'a', name: 'get_report', content: '{}' },
      { role: 'user', content: 'Final step' },
    ], tools);
    expect(rec.reqs[0].messages.at(-1)).toEqual({ role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'a', content: '{}' },
      { type: 'text', text: 'Final step' },
    ] });
  });

  it('returns null text when there are no text blocks; errors map to LLM_ERROR', async () => {
    const rec: { args?: unknown[]; reqs: any[] } = { reqs: [] };
    const t = await getProvider(cfg('anthropic'), { anthropic: fakeAnthropic({ content: [] }, rec) }).complete([{ role: 'user', content: 'q' }], tools);
    expect(t).toEqual({ text: null, toolCalls: [] });
    expect(rec.reqs[0].system).toBeUndefined();
    const p = getProvider(cfg('anthropic'), { anthropic: fakeAnthropic(new Error('boom'), rec) });
    await expect(p.complete([{ role: 'user', content: 'q' }], tools)).rejects.toMatchObject({ code: 'LLM_ERROR', message: 'The AI service is unavailable' });
  });
});

describe('isCompleteSelection', () => {
  it('custom needs a base URL and model, not a key', () => {
    expect(isCompleteSelection({ provider: 'custom', model: 'm', baseUrl: 'http://h/v1', apiKey: '' })).toBe(true);
    expect(isCompleteSelection({ provider: 'custom', model: 'm', apiKey: '' })).toBe(false);
  });

  it('custom base URL must be a valid http(s) URL', () => {
    for (const baseUrl of ['not a url', 'ftp://h/v1', 'h/v1']) {
      expect(isCompleteSelection({ provider: 'custom', model: 'm', apiKey: '', baseUrl })).toBe(false);
    }
    expect(isCompleteSelection({ provider: 'custom', model: 'm', apiKey: '', baseUrl: 'https://h/v1' })).toBe(true);
  });
  it('other providers need a key', () => {
    expect(isCompleteSelection({ provider: 'openai', model: 'm', apiKey: '' })).toBe(false);
    expect(isCompleteSelection({ provider: 'openai', model: 'm', apiKey: 'k' })).toBe(true);
  });
});
