// Client-safe provider registry (no SDK imports).
export type ProviderId = 'openai' | 'anthropic' | 'gemini' | 'deepseek' | 'sahabat' | 'custom';
export const PROVIDER_IDS = ['openai', 'anthropic', 'gemini', 'deepseek', 'sahabat', 'custom'] as const satisfies readonly ProviderId[];
export const PROVIDER_LABELS: Record<ProviderId, string> = {
  openai: 'OpenAI',
  anthropic: 'Claude',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  sahabat: 'Sahabat',
  custom: 'Custom',
};

export type LlmSelection = { provider: ProviderId; model: string; apiKey: string; baseUrl?: string };

function isHttpUrl(v: string): boolean {
  try {
    const p = new URL(v).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
}

/** A selection is usable when it has a model and what its provider needs: a key, or for custom an http(s) base URL. */
export function isCompleteSelection(sel: Partial<LlmSelection>): boolean {
  if (!sel.provider || !sel.model) return false;
  if (sel.provider === 'custom') return !!sel.baseUrl && isHttpUrl(sel.baseUrl);
  return !!sel.apiKey;
}
