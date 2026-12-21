import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '@/server/config';
import type { Answer } from '@/server/answer/compose';
import type { ContextTurn } from '@/server/orchestrator';
import type { ErrorCode } from '@/server/types';
import type { ProviderId } from '@/lib/providers';
import { open, seal } from '@/server/crypto';
import { log } from '@/server/log';
import { readJson, updateJson, type JsonStoreOpts } from '@/server/store/jsonFile';

export type StoredTurn = {
  question: string;
  answer?: Answer;
  error?: { code: ErrorCode; closest?: string[] };
  /** The AI asked a clarifying question instead of answering. */
  clarify?: { reason: 'ambiguous' | 'not_available'; question: string; choices: string[] };
  /** The AI answered small talk directly (no Report was run). */
  reply?: string;
  model?: { provider: ProviderId; model: string };
  at: number;
};
export type ChatSummary = { id: string; title: string; createdAt: number; updatedAt: number };

const MAX_CHATS = 50;
const MAX_TURNS = 30;
const MAX_TITLE = 80;
const MAX_CONTEXT = 5;
const TTL_MS = 90 * 24 * 60 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;

// On disk: { v: 1, data: <AES-GCM sealed JSON> }. Nothing readable (titles, questions, answers) outside `data`.
type Envelope = { v: 1; data: string };
type Index = { chats: ChatSummary[] };
type ChatDoc = { turns: StoredTurn[] };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const envelopeStore = (event: string): JsonStoreOpts<Envelope | null> => ({
  event,
  empty: () => null,
  parse: (json) => (isRecord(json) && json.v === 1 && typeof json.data === 'string' ? (json as Envelope) : null),
});
const indexOpts = envelopeStore('history_index');
const chatOpts = envelopeStore('history_chat');

const userDir = (cfg: Config, userId: string) =>
  path.join(cfg.dataDir, 'history', createHash('sha256').update(userId).digest('hex'));
const indexFile = (cfg: Config, userId: string) => path.join(userDir(cfg, userId), 'index.json');
const chatFile = (cfg: Config, userId: string, id: string) => path.join(userDir(cfg, userId), `${id}.json`);

const unseal = <T>(env: Envelope | null, cfg: Config, empty: () => T): T => {
  if (!env) return empty();
  try { return JSON.parse(open(env.data, cfg.tokenKey)) as T; } catch { log.info({ event: 'history_unseal_failed' }); return empty(); }
};
const unsealForUpdate = <T>(env: Envelope | null, cfg: Config, empty: () => T): T => {
  if (!env) return empty();
  try { return JSON.parse(open(env.data, cfg.tokenKey)) as T; } catch { throw new Error('STORE_UNREADABLE'); }
};
const sealDoc = (doc: unknown, cfg: Config): Envelope => ({ v: 1, data: seal(JSON.stringify(doc), cfg.tokenKey) });

const emptyIndex = (): Index => ({ chats: [] });
const emptyChat = (): ChatDoc => ({ turns: [] });

const readIndex = async (cfg: Config, userId: string): Promise<Index> => {
  const idx = unseal(await readJson(indexFile(cfg, userId), indexOpts), cfg, emptyIndex);
  return Array.isArray(idx.chats) ? idx : emptyIndex();
};
const updateIndex = (cfg: Config, userId: string, mutate: (idx: Index) => void): Promise<Index> =>
  updateJson(indexFile(cfg, userId), indexOpts, (env) => {
    const idx = unsealForUpdate(env, cfg, emptyIndex);
    if (!Array.isArray(idx.chats)) idx.chats = [];
    mutate(idx);
    return sealDoc(idx, cfg);
  }).then((env) => unseal(env, cfg, emptyIndex));

const removeFiles = (cfg: Config, userId: string, ids: string[]) =>
  Promise.all(ids.map((id) => fs.rm(chatFile(cfg, userId, id), { force: true })));

const makeTitle = (text: string) => {
  const t = text.trim();
  return t.length > MAX_TITLE ? `${t.slice(0, MAX_TITLE - 1)}…` : t;
};

export async function createChat(cfg: Config, userId: string, firstQuestion: string, now: number = Date.now()): Promise<ChatSummary> {
  const summary: ChatSummary = { id: randomBytes(16).toString('base64url'), title: makeTitle(firstQuestion), createdAt: now, updatedAt: now };
  // Index first: if it fails, no chat file exists; if the file write fails, the entry is rolled back.
  let dropped: string[] = [];
  await updateIndex(cfg, userId, (idx) => {
    idx.chats.push(summary);
    if (idx.chats.length > MAX_CHATS) {
      idx.chats.sort((a, b) => b.updatedAt - a.updatedAt);
      dropped = idx.chats.splice(MAX_CHATS).map((c) => c.id);
    }
  });
  try {
    await updateJson(chatFile(cfg, userId, summary.id), chatOpts, () => sealDoc(emptyChat(), cfg));
  } catch (e) {
    await updateIndex(cfg, userId, (idx) => { idx.chats = idx.chats.filter((c) => c.id !== summary.id); }).catch(() => undefined);
    throw e;
  }
  await removeFiles(cfg, userId, dropped);
  return summary;
}

export async function appendTurn(cfg: Config, userId: string, id: string, turn: StoredTurn): Promise<void> {
  if (!ID_RE.test(id)) throw new Error('NOT_FOUND');
  const idx = await readIndex(cfg, userId);
  if (!idx.chats.some((c) => c.id === id)) throw new Error('NOT_FOUND');
  await updateJson(chatFile(cfg, userId, id), chatOpts, (env) => {
    // Never recreate the file of a chat deleted while this append was queued.
    // createChat always writes the file, so a missing one means the chat was deleted.
    if (env === null) throw new Error('NOT_FOUND');
    const doc = unsealForUpdate(env, cfg, emptyChat);
    if (!Array.isArray(doc.turns)) doc.turns = [];
    if (doc.turns.length >= MAX_TURNS) throw new Error('FULL');
    doc.turns.push(turn);
    return sealDoc(doc, cfg);
  });
  await updateIndex(cfg, userId, (i) => {
    const c = i.chats.find((x) => x.id === id);
    if (c) c.updatedAt = Math.max(c.updatedAt, turn.at);
  });
}

export async function listChats(cfg: Config, userId: string, now: number = Date.now()): Promise<ChatSummary[]> {
  const before = await readIndex(cfg, userId);
  if (before.chats.some((c) => now - c.updatedAt > TTL_MS)) {
    let expired: string[] = [];
    const idx = await updateIndex(cfg, userId, (i) => {
      expired = i.chats.filter((c) => now - c.updatedAt > TTL_MS).map((c) => c.id);
      i.chats = i.chats.filter((c) => !expired.includes(c.id));
    });
    await removeFiles(cfg, userId, expired);
    return [...idx.chats].sort((a, b) => b.updatedAt - a.updatedAt);
  }
  return [...before.chats].sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getChat(cfg: Config, userId: string, id: string): Promise<{ summary: ChatSummary; turns: StoredTurn[] } | null> {
  if (!ID_RE.test(id)) return null;
  const summary = (await readIndex(cfg, userId)).chats.find((c) => c.id === id);
  if (!summary) return null;
  const doc = unseal(await readJson(chatFile(cfg, userId, id), chatOpts), cfg, emptyChat);
  return { summary, turns: Array.isArray(doc.turns) ? doc.turns : [] };
}

export async function renameChat(cfg: Config, userId: string, id: string, title: string): Promise<void> {
  if (!ID_RE.test(id)) throw new Error('NOT_FOUND');
  let found = false;
  await updateIndex(cfg, userId, (idx) => {
    const c = idx.chats.find((x) => x.id === id);
    if (c) { c.title = makeTitle(title); found = true; }
  });
  if (!found) throw new Error('NOT_FOUND');
}

export async function deleteChat(cfg: Config, userId: string, id: string): Promise<void> {
  if (!ID_RE.test(id)) return;
  await updateIndex(cfg, userId, (idx) => { idx.chats = idx.chats.filter((c) => c.id !== id); });
  await removeFiles(cfg, userId, [id]);
}

const MAX_CONTEXT_IDS = 10;

export function toContext(turns: StoredTurn[]): ContextTurn[] {
  return turns.slice(-MAX_CONTEXT).map((t) => {
    const a = t.answer;
    const ctx: ContextTurn = {
      question: t.question,
      reports: a ? a.sources.map((s) => s.reportName) : [],
      periods: a ? a.sources.map((s) => s.period) : [],
      filters: a ? a.sources.flatMap((s) => s.filters) : [],
      lookups: a ? a.records.map((r) => r.title) : [],
    };
    if (t.clarify) ctx.clarify = { question: t.clarify.question, choices: t.clarify.choices };
    if (t.reply) ctx.reply = t.reply;
    if (a) {
      const records = a.records
        // idColumn -1: a setup table without record ids.
        .filter((r) => r.idColumn === undefined || r.idColumn >= 0)
        .map((r) => ({
          title: r.title,
          // Empty cells keep their position (placeholder) so ordinals stay aligned with the table.
          ids: r.rows.slice(0, MAX_CONTEXT_IDS).map((row) => {
            const c = row[r.idColumn ?? 0];
            return c === null || c === undefined || String(c) === '' ? '—' : String(c).slice(0, 80);
          }),
        }))
        .filter((r) => r.ids.some((id) => id !== '—'));
      if (records.length > 0) ctx.records = records;
      if (a.recordNotes && a.recordNotes.length > 0) ctx.notes = a.recordNotes;
    }
    // Trend marks (\u0002-\u0004) are for the screen only.
    if (a) ctx.answerText = a.text.replace(/[\u0002-\u0004]/g, '');
    else if (t.error) ctx.failed = true;
    return ctx;
  });
}
