import { describe, it, expect } from 'vitest';
import { loadConfig } from './config';

const key32 = Buffer.alloc(32, 7).toString('base64');
const base = (): Record<string, string | undefined> => ({
  SF_CLIENT_ID: 'client-id',
  SF_CALLBACK_URL: 'http://localhost:3000/api/auth/callback',
  SESSION_SECRET: 'x'.repeat(32),
  TOKEN_ENC_KEY: key32,
  LLM_PROVIDER: 'openai',
  LLM_MODEL: 'some-model',
  LLM_API_KEY: 'test-key',
});

const load = (env: Record<string, string | undefined>) => loadConfig(env as unknown as NodeJS.ProcessEnv);

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = load(base());
    expect(c.sfApiVersion).toBe('v62.0');
    expect(c.sfBin).toBe('sf');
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
    expect(() => load({ ...base(), LLM_PROVIDER: 'gemini' })).toThrow();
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
});
