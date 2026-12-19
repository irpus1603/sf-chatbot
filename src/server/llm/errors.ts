import { AppError } from '../types';

/** Map any SDK/network error to a safe AppError: no key, body or raw message leaks. */
export function toLlmError(err: unknown): AppError {
  const status = (err as { status?: unknown } | null)?.status;
  return new AppError(
    'LLM_ERROR',
    'The AI service is unavailable',
    typeof status === 'number' ? { status } : undefined,
  );
}
