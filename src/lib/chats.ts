import type { ChatSummary, StoredTurn } from '@/server/history/store';

export type { ChatSummary, StoredTurn };

/* Client side of the chat history: fetch helpers and a tiny store the sidebar subscribes to.
   Titles and questions are never logged. */
let chats: ChatSummary[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const subscribeChats = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
export const getChatsSnapshot = () => chats;
export const getServerChats = (): ChatSummary[] => [];
export function resetChats(): void { chats = []; emit(); }

const byNewest = (list: ChatSummary[]) => [...list].sort((a, b) => b.updatedAt - a.updatedAt);

export async function refreshChats(): Promise<void> {
  try {
    const res = await fetch('/api/conversations', { cache: 'no-store' });
    if (!res.ok) return;
    const body = (await res.json()) as { chats?: ChatSummary[] };
    if (Array.isArray(body.chats)) { chats = byNewest(body.chats); emit(); }
  } catch { /* keep the list we have */ }
}

export type LoadedChat = { summary: ChatSummary; turns: StoredTurn[] };
/** null = not available (404); throws on any other failure. */
export async function loadChat(id: string): Promise<LoadedChat | null> {
  const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('load');
  return (await res.json()) as LoadedChat;
}

export async function renameChat(id: string, title: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }),
    });
    if (!res.ok) return false;
    const s = (await res.json()) as ChatSummary;
    chats = chats.map((c) => (c.id === id ? { ...c, title: s.title ?? title } : c));
    emit();
    return true;
  } catch { return false; }
}

export async function deleteChat(id: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) return false;
    chats = chats.filter((c) => c.id !== id);
    emit();
    return true;
  } catch { return false; }
}

/* Removes the old localStorage list of recent questions (replaced by server-side chats). */
export function dropLegacyRecent(): void {
  try { localStorage.removeItem('cb_recent'); } catch { /* ignore */ }
}
