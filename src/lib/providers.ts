// Client-safe provider registry (no SDK imports).
export type ProviderId = 'openai' | 'anthropic' | 'gemini' | 'deepseek' | 'custom';
export const PROVIDER_IDS = ['openai', 'anthropic', 'gemini', 'deepseek', 'custom'] as const satisfies readonly ProviderId[];
export const PROVIDER_LABELS: Record<ProviderId, string> = {
  openai: 'OpenAI',
  anthropic: 'Claude',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  custom: 'Custom',
};
