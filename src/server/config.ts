import { z } from 'zod';

export type Config = {
  sfLoginUrl: string;
  sfClientId: string;
  sfCallbackUrl: string;
  sfApiVersion: string;
  sfBin: string;
  chatbotFolders: string[];
  dataDir: string;
  sessionSecret: string;
  tokenKey: Buffer;
  llmProvider: 'openai' | 'anthropic' | 'deepseek';
  llmModel: string;
  llmApiKey: string;
  currency: string;
};

const schema = z.object({
  SF_LOGIN_URL: z.string().min(1).default('https://b2b-io--cpqpro.sandbox.my.salesforce.com'),
  SF_CLIENT_ID: z.string().min(1),
  SF_CALLBACK_URL: z.string().min(1),
  SF_API_VERSION: z.string().min(1).default('v62.0'),
  SF_BIN: z.string().min(1).default('sf'),
  CHATBOT_FOLDERS: z.string().default('AI Chatbot – Leadership'),
  DATA_DIR: z.string().min(1).default('./.data'),
  SESSION_SECRET: z.string().min(32),
  TOKEN_ENC_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'TOKEN_ENC_KEY must be base64 of exactly 32 bytes',
  }),
  LLM_PROVIDER: z.enum(['openai', 'anthropic', 'deepseek']),
  LLM_MODEL: z.string().min(1),
  LLM_API_KEY: z.string().min(1),
  CURRENCY: z.string().min(1).default('IDR'),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const e = schema.parse(cleaned);
  const folders = e.CHATBOT_FOLDERS.split(',').map((s) => s.trim()).filter(Boolean);
  if (folders.length === 0) throw new Error('CHATBOT_FOLDERS must contain at least one folder name');
  return {
    sfLoginUrl: e.SF_LOGIN_URL,
    sfClientId: e.SF_CLIENT_ID,
    sfCallbackUrl: e.SF_CALLBACK_URL,
    sfApiVersion: e.SF_API_VERSION,
    sfBin: e.SF_BIN,
    chatbotFolders: folders,
    dataDir: e.DATA_DIR,
    sessionSecret: e.SESSION_SECRET,
    tokenKey: Buffer.from(e.TOKEN_ENC_KEY, 'base64'),
    llmProvider: e.LLM_PROVIDER,
    llmModel: e.LLM_MODEL,
    llmApiKey: e.LLM_API_KEY,
    currency: e.CURRENCY,
  };
}
