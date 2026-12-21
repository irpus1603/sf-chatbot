import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { loadConfig, loadAgentConfig } from './config';

const key32 = Buffer.alloc(32, 7).toString('base64');
const base = (): Record<string, string | undefined> => ({
  SF_CLIENT_ID: 'client-id',
  SF_CALLBACK_URL: 'http://localhost:3000/api/auth/callback',
  SESSION_SECRET: 'x'.repeat(32),
  TOKEN_ENC_KEY: key32,
});

const load = (env: Record<string, string | undefined>) => loadConfig(env as unknown as NodeJS.ProcessEnv);

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = load(base());
    expect(c.sfApiVersion).toBe('v62.0');
    expect(c.sfBin).toBe('sf');
    expect(c.sfTransport).toBe('direct');
    expect(c.sfLoginUrl).toBe('https://b2b-io--cpqpro.sandbox.my.salesforce.com');
    expect(c.chatbotFolders).toEqual(['AI Chatbot – Leadership']);
    expect(c.dataDir).toBe('./.data');
    expect(c.currency).toBe('IDR');
    expect(c.tokenKey.length).toBe(32);
  });

  it('splits and trims CHATBOT_FOLDERS', () => {
    expect(load({ ...base(), CHATBOT_FOLDERS: 'A, B' }).chatbotFolders).toEqual(['A', 'B']);
  });

  it('rejects a TOKEN_ENC_KEY that is not 32 bytes', () => {
    expect(() => load({ ...base(), TOKEN_ENC_KEY: Buffer.alloc(16).toString('base64') })).toThrow();
  });

  it('rejects a short SESSION_SECRET', () => {
    expect(() => load({ ...base(), SESSION_SECRET: 'short' })).toThrow();
  });

  it('rejects an unknown LLM_PROVIDER', () => {
    expect(() => load({ ...base(), LLM_PROVIDER: 'bogus', LLM_MODEL: 'm' })).toThrow();
  });

  it('LLM_* are optional: envLlm is null without them', () => {
    expect(load(base()).envLlm).toBeNull();
  });

  it('builds envLlm from LLM_*', () => {
    expect(load({ ...base(), LLM_PROVIDER: 'gemini', LLM_MODEL: 'm', LLM_API_KEY: 'k' }).envLlm).toEqual({ provider: 'gemini', model: 'm', apiKey: 'k' });
  });

  it('drops LLM_BASE_URL for non-custom providers', () => {
    const c = load({ ...base(), LLM_PROVIDER: 'openai', LLM_MODEL: 'm', LLM_API_KEY: 'k', LLM_BASE_URL: 'http://x/v1' });
    expect(c.envLlm).toEqual({ provider: 'openai', model: 'm', apiKey: 'k' });
  });

  it('ignores a custom env selection whose base URL is not http(s)', () => {
    expect(load({ ...base(), LLM_PROVIDER: 'custom', LLM_MODEL: 'm', LLM_BASE_URL: 'ftp://x' }).envLlm).toBeNull();
  });

  it('custom provider needs no key and keeps the base URL', () => {
    const c = load({ ...base(), LLM_PROVIDER: 'custom', LLM_MODEL: 'm', LLM_BASE_URL: 'http://10.0.0.5:8000/v1' });
    expect(c.envLlm).toEqual({ provider: 'custom', model: 'm', apiKey: '', baseUrl: 'http://10.0.0.5:8000/v1' });
  });

  it('F10: incomplete LLM_* logs env_llm_incomplete with the provider and no key', () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    load({ ...base(), LLM_PROVIDER: 'openai', LLM_API_KEY: 'dummy-secret-key' });
    const logged = out.mock.calls.map((c) => String(c[0])).join('');
    out.mockRestore();
    expect(logged).toContain('env_llm_incomplete');
    expect(logged).toContain('openai');
    expect(logged).not.toContain('dummy-secret-key');
  });

  it('incomplete LLM_* gives null', () => {
    expect(load({ ...base(), LLM_PROVIDER: 'openai', LLM_MODEL: 'm' }).envLlm).toBeNull();
  });

  it('parses ADMIN_USERS: trimmed, usernames lower-cased, ids kept', () => {
    expect(load({ ...base(), ADMIN_USERS: ' Alice@X.com ,005xx0000012345AAA' }).adminUsers).toEqual(['alice@x.com', '005xx0000012345AAA']);
    expect(load(base()).adminUsers).toEqual([]);
  });

  it('rejects missing required keys', () => {
    const env = base();
    delete env.SF_CLIENT_ID;
    expect(() => load(env)).toThrow();
  });

  it('treats empty-string values as unset', () => {
    const c = load({ ...base(), SF_API_VERSION: '', CHATBOT_FOLDERS: '', CURRENCY: '' });
    expect(c.sfApiVersion).toBe('v62.0');
    expect(c.chatbotFolders).toEqual(['AI Chatbot – Leadership']);
    expect(c.currency).toBe('IDR');
  });

  it('rejects CHATBOT_FOLDERS with no non-empty folder', () => {
    expect(() => load({ ...base(), CHATBOT_FOLDERS: ',' })).toThrow();
  });

  it('drops empty folder items', () => {
    expect(load({ ...base(), CHATBOT_FOLDERS: 'A,, B,' }).chatbotFolders).toEqual(['A', 'B']);
  });

  it('defaults sfHomeRoot, and agentUrl/agentSecret are null', () => {
    const c = load({ ...base(), DATA_DIR: '/d' });
    expect(c.sfHomeRoot).toBe(path.join('/d', 'sfhome'));
    expect(c.agentUrl).toBeNull();
    expect(c.agentSecret).toBeNull();
  });

  it('reads AGENT_URL and AGENT_SECRET', () => {
    const c = load({ ...base(), AGENT_URL: 'http://127.0.0.1:4000', AGENT_SECRET: 'a'.repeat(32) });
    expect(c.agentUrl).toBe('http://127.0.0.1:4000');
    expect(c.agentSecret).toBe('a'.repeat(32));
  });

  it('rejects an AGENT_SECRET shorter than 32', () => {
    expect(() => load({ ...base(), AGENT_SECRET: 'short' })).toThrow();
  });
});

describe('agent mode', () => {
  const agentEnv = (): Record<string, string | undefined> => ({ TOKEN_ENC_KEY: key32, DATA_DIR: '/d', AGENT_SECRET: 'a'.repeat(32) });
  const loadA = (env: Record<string, string | undefined>) => loadConfig(env as unknown as NodeJS.ProcessEnv, { agent: true });

  it('does not need SESSION_SECRET, SF_CLIENT_ID or SF_CALLBACK_URL and uses agent/sf', () => {
    const c = loadA(agentEnv());
    expect(c.sfHomeRoot).toBe(path.join('/d', 'agent', 'sf'));
    expect(c.sessionSecret).toBe('');
    expect(c.sfClientId).toBe('');
    expect(c.sfCallbackUrl).toBe('');
  });

  it('requires AGENT_SECRET', () => {
    const env = agentEnv();
    delete env.AGENT_SECRET;
    expect(() => loadA(env)).toThrow();
  });

  it('rejects a short AGENT_SECRET', () => {
    expect(() => loadA({ ...agentEnv(), AGENT_SECRET: 'short' })).toThrow();
  });
});

describe('loadAgentConfig', () => {
  const env = (port: string | undefined): NodeJS.ProcessEnv =>
    ({ TOKEN_ENC_KEY: key32, AGENT_SECRET: 'a'.repeat(32), AGENT_PORT: port }) as unknown as NodeJS.ProcessEnv;

  it('returns agentPort', () => {
    expect(loadAgentConfig(env('4000')).agentPort).toBe(4000);
  });
  it('rejects port 80, abc and missing', () => {
    expect(() => loadAgentConfig(env('80'))).toThrow();
    expect(() => loadAgentConfig(env('abc'))).toThrow();
    expect(() => loadAgentConfig(env(undefined))).toThrow();
  });
});
