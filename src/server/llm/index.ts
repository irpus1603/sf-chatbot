import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { LlmSelection } from '@/lib/providers';
import { createAnthropicProvider } from './anthropic';
import { createOpenAiCompatProvider } from './openaiCompat';
import { createTokenSource, parseServiceAccount, vertexBaseUrl } from './vertex';
import { LLM_MAX_RETRIES, LLM_TIMEOUT_MS, type LlmProvider } from './types';

export type { LlmMessage, LlmProvider, LlmTurn } from './types';
export type { ProviderId } from '@/lib/providers';
export { PROVIDER_IDS, isCompleteSelection } from '@/lib/providers';
export type { LlmSelection } from '@/lib/providers';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
// Self-hosted Sahabat endpoint (OpenAI-compatible, served model alias `sahabat-llm`), the one the cpaas portal uses.
const SAHABAT_BASE_URL = 'https://sahabat.signalhub.id/v1';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';

const MAX_TOKEN_SOURCES = 10;
const tokenSources = new Map<string, () => Promise<string>>();

function vertexClientOptions(sel: LlmSelection) {
  const sa = parseServiceAccount(sel.apiKey);
  const id = `${sa.client_email}|${sa.private_key_id}`;
  let src = tokenSources.get(id);
  if (!src) {
    if (tokenSources.size >= MAX_TOKEN_SOURCES) tokenSources.delete(tokenSources.keys().next().value as string);
    src = createTokenSource(sa);
    tokenSources.set(id, src);
  }
  return { apiKey: src, baseURL: vertexBaseUrl(sa.project_id, sel.region ?? 'global') };
}

export function getProvider(sel: LlmSelection, deps: { openai?: new (opts: any) => any; anthropic?: new (opts: any) => any; maxRetries?: number } = {}): LlmProvider {
  const base = { apiKey: sel.apiKey, timeout: LLM_TIMEOUT_MS, maxRetries: deps.maxRetries ?? LLM_MAX_RETRIES };
  if (sel.provider === 'anthropic') {
    const Ctor = deps.anthropic ?? Anthropic;
    return createAnthropicProvider(new Ctor(base), sel.model);
  }
  const Ctor = deps.openai ?? OpenAI;
  let opts: Record<string, unknown> = base;
  if (sel.provider === 'deepseek') opts = { ...base, baseURL: DEEPSEEK_BASE_URL };
  else if (sel.provider === 'gemini') opts = { ...base, baseURL: GEMINI_BASE_URL };
  else if (sel.provider === 'sahabat') opts = { ...base, baseURL: SAHABAT_BASE_URL };
  else if (sel.provider === 'custom') opts = { ...base, apiKey: sel.apiKey || 'none', baseURL: sel.baseUrl };
  else if (sel.provider === 'vertex') return createOpenAiCompatProvider(new Ctor({ ...base, ...vertexClientOptions(sel) }), `google/${sel.model}`);
  return createOpenAiCompatProvider(new Ctor(opts), sel.model);
}
