import { readStored, writeStored } from './storage';

export const RECENT_KEY = 'cb_recent';
export const RECENT_MAX = 10;

export function parseRecent(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch { return []; }
}

export function getRecent(): string[] {
  return parseRecent(readStored(RECENT_KEY));
}

/* Newest first, no duplicates, at most ten. writeStored notifies the sidebar's subscribers. */
export function pushRecent(question: string): void {
  const q = question.trim();
  if (!q) return;
  const next = [q, ...getRecent().filter((x) => x !== q)].slice(0, RECENT_MAX);
  writeStored(RECENT_KEY, JSON.stringify(next));
}
