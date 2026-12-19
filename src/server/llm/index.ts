import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { Config } from '../config';
import { createAnthropicProvider } from './anthropic';
import { createOpenAiCompatProvider } from './openaiCompat';
import { LLM_MAX_RETRIES, LLM_TIMEOUT_MS, type LlmProvider } from './types';

export type { LlmMessage, LlmProvider, LlmTurn } from './types';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

export function getProvider(cfg: Config, deps: { openai?: any; anthropic?: any } = {}): LlmProvider {
  const base = { apiKey: cfg.llmApiKey, timeout: LLM_TIMEOUT_MS, maxRetries: LLM_MAX_RETRIES };
  if (cfg.llmProvider === 'anthropic') {
    const Ctor = deps.anthropic ?? Anthropic;
    return createAnthropicProvider(new Ctor(base), cfg.llmModel);
  }
  const Ctor = deps.openai ?? OpenAI;
  const opts = cfg.llmProvider === 'deepseek' ? { ...base, baseURL: DEEPSEEK_BASE_URL } : base;
  return createOpenAiCompatProvider(new Ctor(opts), cfg.llmModel);
}
