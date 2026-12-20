import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { ProviderId } from '@/lib/providers';
import { createAnthropicProvider } from './anthropic';
import { createOpenAiCompatProvider } from './openaiCompat';
import { LLM_MAX_RETRIES, LLM_TIMEOUT_MS, type LlmProvider } from './types';

export type { LlmMessage, LlmProvider, LlmTurn } from './types';
export type { ProviderId } from '@/lib/providers';
export { PROVIDER_IDS } from '@/lib/providers';

export type LlmSelection = { provider: ProviderId; model: string; apiKey: string; baseUrl?: string };

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';

/** A selection is usable when it has a model and what its provider needs: a key, or for custom a base URL. */
export function isCompleteSelection(sel: Partial<LlmSelection>): boolean {
  if (!sel.provider || !sel.model) return false;
  if (sel.provider === 'custom') return !!sel.baseUrl;
  return !!sel.apiKey;
}

export function getProvider(sel: LlmSelection, deps: { openai?: any; anthropic?: any } = {}): LlmProvider {
  const base = { apiKey: sel.apiKey, timeout: LLM_TIMEOUT_MS, maxRetries: LLM_MAX_RETRIES };
  if (sel.provider === 'anthropic') {
    const Ctor = deps.anthropic ?? Anthropic;
    return createAnthropicProvider(new Ctor(base), sel.model);
  }
  const Ctor = deps.openai ?? OpenAI;
  let opts: Record<string, unknown> = base;
  if (sel.provider === 'deepseek') opts = { ...base, baseURL: DEEPSEEK_BASE_URL };
  else if (sel.provider === 'gemini') opts = { ...base, baseURL: GEMINI_BASE_URL };
  else if (sel.provider === 'custom') opts = { ...base, apiKey: sel.apiKey || 'none', baseURL: sel.baseUrl };
  return createOpenAiCompatProvider(new Ctor(opts), sel.model);
}
