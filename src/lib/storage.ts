/* Small localStorage helpers shared by the shell. Every access is guarded: storage can be
   blocked (private mode) and must never break the page. */
const listeners = new Set<() => void>();

export function readStored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function writeStored(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
  listeners.forEach((l) => l());
}

export function subscribeStored(cb: () => void): () => void {
  listeners.add(cb);
  window.addEventListener('storage', cb);
  return () => { listeners.delete(cb); window.removeEventListener('storage', cb); };
}
