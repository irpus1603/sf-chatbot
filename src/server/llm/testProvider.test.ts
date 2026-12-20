import { describe, expect, it } from 'vitest';
import { AppError } from '../types';
import { testProvider } from './testProvider';
import type { LlmProvider } from './types';

const sel = { provider: 'openai', model: 'm', apiKey: 'sk-abcd1234wxyz' } as const;
const failing = (e: unknown): { getProvider: () => LlmProvider } => ({ getProvider: () => ({ complete: async () => { throw e; } }) });

describe('testProvider', () => {
  it('ok when the reply calls the ping tool, and sends the dummy tool', async () => {
    let seen: unknown[] = [];
    const r = await testProvider(sel, { getProvider: () => ({ complete: async (m, t) => { seen = [m, t]; return { text: null, toolCalls: [{ id: '1', name: 'ping', input: {} }] }; } }) });
    expect(r).toEqual({ ok: true });
    expect(seen[0]).toEqual([{ role: 'user', content: 'Call the ping tool.' }]);
    expect((seen[1] as { name: string }[]).map((t) => t.name)).toEqual(['ping']);
  });
  it('401 maps to auth and never echoes the provider message', async () => {
    const r = await testProvider(sel, failing({ status: 401, message: 'Incorrect API key sk-abcd1234wxyz' }));
    expect(r).toEqual({ ok: false, reason: 'auth' });
    expect(JSON.stringify(r)).not.toContain('sk-abcd');
  });
  it('reads the status from an AppError detail too', async () => {
    expect(await testProvider(sel, failing(new AppError('LLM_ERROR', 'x', { status: 403 })))).toEqual({ ok: false, reason: 'auth' });
    expect(await testProvider(sel, failing(new AppError('LLM_ERROR', 'x', { status: 404 })))).toEqual({ ok: false, reason: 'model' });
  });
  it('404 is model; no status is unreachable; other statuses are other', async () => {
    expect(await testProvider(sel, failing({ status: 404 }))).toEqual({ ok: false, reason: 'model' });
    expect(await testProvider(sel, failing(new Error('ECONNREFUSED')))).toEqual({ ok: false, reason: 'unreachable' });
    expect(await testProvider(sel, failing({ status: 500 }))).toEqual({ ok: false, reason: 'other' });
  });
  it('times out', async () => {
    const r = await testProvider(sel, { timeoutMs: 20, getProvider: () => ({ complete: () => new Promise(() => {}) }) });
    expect(r).toEqual({ ok: false, reason: 'timeout' });
  });
  it('no tool call is no_tools', async () => {
    const r = await testProvider(sel, { getProvider: () => ({ complete: async () => ({ text: 'hi', toolCalls: [] }) }) });
    expect(r).toEqual({ ok: false, reason: 'no_tools' });
  });
});
