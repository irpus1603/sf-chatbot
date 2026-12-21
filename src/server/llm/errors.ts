import { AppError } from '../types';

/** Map any SDK/network error to a safe AppError: no key, body or raw message leaks. */
export function toLlmError(err: unknown): AppError {
  const o = err as { status?: unknown; cause?: { status?: unknown } } | null;
  const status = typeof o?.status === 'number' ? o.status : o?.cause?.status;
  if (typeof status === 'number') return new AppError('LLM_ERROR', 'The AI service is unavailable', { status });
  // A connection failure has no status: keep only the network error code (e.g. ETIMEDOUT), never a message.
  const cause = (err as { cause?: { code?: unknown; cause?: { code?: unknown } } } | null)?.cause;
  const code = cause?.cause?.code ?? cause?.code;
  return new AppError('LLM_ERROR', 'The AI service is unavailable', typeof code === 'string' && /^[A-Z_]{2,32}$/.test(code) ? { status: 0, net: code } : undefined);
}
