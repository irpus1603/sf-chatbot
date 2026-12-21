import path from 'node:path';
import { z } from 'zod';
import { log } from '@/server/log';
import { PROVIDER_IDS, isCompleteSelection, type LlmSelection } from '@/lib/providers';

export type Config = {
  sfLoginUrl: string;
  sfClientId: string;
  sfCallbackUrl: string;
  sfApiVersion: string;
  sfBin: string;
  // How Salesforce is called: 'direct' REST with the user's token (default), or 'cli' via the sf CLI.
  sfTransport?: 'direct' | 'cli';
  chatbotFolders: string[];
  dataDir: string;
  sessionSecret: string;
  tokenKey: Buffer;
  envLlm: LlmSelection | null;
  adminUsers: string[];
  currency: string;
  sfHomeRoot: string;
  agentUrl: string | null;
  agentSecret: string | null;
};

const schema = z.object({
  SF_LOGIN_URL: z.string().min(1).default('https://b2b-io--cpqpro.sandbox.my.salesforce.com'),
  SF_CLIENT_ID: z.string().min(1),
  SF_CALLBACK_URL: z.string().min(1),
  SF_API_VERSION: z.string().min(1).default('v62.0'),
  SF_BIN: z.string().min(1).default('sf'),
  SF_TRANSPORT: z.enum(['direct', 'cli']).default('direct'),
  CHATBOT_FOLDERS: z.string().default('AI Chatbot – Leadership'),
  DATA_DIR: z.string().min(1).default('./.data'),
  SESSION_SECRET: z.string().min(32),
  TOKEN_ENC_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'TOKEN_ENC_KEY must be base64 of exactly 32 bytes',
  }),
  LLM_PROVIDER: z.enum(PROVIDER_IDS).optional(),
  LLM_MODEL: z.string().min(1).optional(),
  LLM_API_KEY: z.string().min(1).optional(),
  LLM_BASE_URL: z.string().min(1).optional(),
  ADMIN_USERS: z.string().default(''),
  CURRENCY: z.string().min(1).default('IDR'),
  AGENT_URL: z.string().min(1).optional(),
  AGENT_SECRET: z.string().min(32).optional(),
});

// In agent mode the web-only settings are optional and AGENT_SECRET is required.
const agentSchema = schema.extend({
  SF_CLIENT_ID: z.string().min(1).optional(),
  SF_CALLBACK_URL: z.string().min(1).optional(),
  SESSION_SECRET: z.string().min(32).optional(),
  AGENT_SECRET: z.string().min(32),
});

const warnedIncomplete = new Set<string>();

export function loadConfig(env: NodeJS.ProcessEnv = process.env, opts: { agent?: boolean } = {}): Config {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const e = opts.agent ? agentSchema.parse(cleaned) : schema.parse(cleaned);
  const folders = e.CHATBOT_FOLDERS.split(',').map((s) => s.trim()).filter(Boolean);
  if (folders.length === 0) throw new Error('CHATBOT_FOLDERS must contain at least one folder name');
  let envLlm: LlmSelection | null = null;
  if (e.LLM_PROVIDER && e.LLM_MODEL) {
    const sel: LlmSelection = { provider: e.LLM_PROVIDER, model: e.LLM_MODEL, apiKey: e.LLM_API_KEY ?? '' };
    if (e.LLM_PROVIDER === 'custom' && e.LLM_BASE_URL) sel.baseUrl = e.LLM_BASE_URL;
    if (isCompleteSelection(sel)) envLlm = sel;
  }
  if (!envLlm && (e.LLM_PROVIDER || e.LLM_MODEL || e.LLM_API_KEY || e.LLM_BASE_URL)) {
    const k = e.LLM_PROVIDER ?? 'none';
    if (!warnedIncomplete.has(k)) {
      warnedIncomplete.add(k);
      log.info({ event: 'env_llm_incomplete', provider: e.LLM_PROVIDER ?? null });
    }
  }
  // Salesforce user ids (15 or 18 alphanumeric) are case-sensitive; usernames are not.
  const adminUsers = e.ADMIN_USERS.split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => (/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(s) ? s : s.toLowerCase()));
  return {
    sfLoginUrl: e.SF_LOGIN_URL,
    sfClientId: e.SF_CLIENT_ID ?? '',
    sfCallbackUrl: e.SF_CALLBACK_URL ?? '',
    sfApiVersion: e.SF_API_VERSION,
    sfBin: e.SF_BIN,
    sfTransport: e.SF_TRANSPORT,
    chatbotFolders: folders,
    dataDir: e.DATA_DIR,
    sessionSecret: e.SESSION_SECRET ?? '',
    tokenKey: Buffer.from(e.TOKEN_ENC_KEY, 'base64'),
    envLlm,
    adminUsers,
    currency: e.CURRENCY,
    sfHomeRoot: opts.agent ? path.join(e.DATA_DIR, 'agent', 'sf') : path.join(e.DATA_DIR, 'sfhome'),
    agentUrl: e.AGENT_URL ?? null,
    agentSecret: e.AGENT_SECRET ?? null,
  };
}

export function loadAgentConfig(env: NodeJS.ProcessEnv = process.env): Config & { agentPort: number } {
  const cfg = loadConfig(env, { agent: true });
  const port = z.coerce.number().int().min(1024).max(65535).parse(env.AGENT_PORT === '' ? undefined : env.AGENT_PORT);
  return { ...cfg, agentPort: port };
}
