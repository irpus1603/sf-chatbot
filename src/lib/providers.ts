// Client-safe provider registry (no SDK imports).
export type ProviderId = 'openai' | 'anthropic' | 'gemini' | 'deepseek' | 'sahabat' | 'custom' | 'vertex';
export const PROVIDER_IDS = ['openai', 'anthropic', 'gemini', 'deepseek', 'sahabat', 'custom', 'vertex'] as const satisfies readonly ProviderId[];
export const PROVIDER_LABELS: Record<ProviderId, string> = {
  openai: 'OpenAI',
  anthropic: 'Claude',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  sahabat: 'Sahabat',
  custom: 'Custom',
  vertex: 'Gemini (Vertex)',
};

export const VERTEX_REGION_RE = /^(global|[a-z]+-[a-z]+\d+)$/;

export type LlmSelection = { provider: ProviderId; model: string; apiKey: string; baseUrl?: string; region?: string };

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
  if (sel.provider === 'vertex') return !!sel.apiKey && !!sel.region && VERTEX_REGION_RE.test(sel.region);
  return !!sel.apiKey;
}
