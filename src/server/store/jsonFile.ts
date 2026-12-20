import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { log } from '@/server/log';

export type JsonStoreOpts<T> = {
  /** Log event prefix: `<event>_unreadable`, `<event>_corrupt_moved`. */
  event: string;
  empty: () => T;
  /** Returns the validated document, or null when the content is not a valid document. */
  parse: (json: unknown) => T | null;
};

const queues = new Map<string, Promise<unknown>>();

/** Serialises work per file path so concurrent read-modify-write cycles cannot lose each other's change. */
function enqueue<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(file) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => undefined);
  queues.set(file, tail);
  void tail.then(() => { if (queues.get(file) === tail) queues.delete(file); });
  return run;
}

type Loaded<T> = { ok: true; data: T } | { ok: false; reason: 'missing' | 'unreadable' | 'corrupt' };

async function load<T>(file: string, o: JsonStoreOpts<T>): Promise<Loaded<T>> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, reason: 'missing' };
    log.info({ event: `${o.event}_unreadable` });
    return { ok: false, reason: 'unreadable' };
  }
  try {
    const data = o.parse(JSON.parse(raw));
    if (data !== null) return { ok: true, data };
  } catch { /* corrupt */ }
  return { ok: false, reason: 'corrupt' };
}

async function moveAside(file: string, event: string): Promise<void> {
  try {
    const aside = `${file}.corrupt-${Date.now()}`;
    await fs.rename(file, aside);
    await fs.chmod(aside, 0o600);
    log.info({ event: `${event}_corrupt_moved` });
  } catch { /* already moved */ }
}

/** Load, moving a corrupt file aside. Call only from inside the file's queue (or accept that it re-checks first). */
async function loadMovingCorrupt<T>(file: string, o: JsonStoreOpts<T>, forUpdate = false): Promise<T> {
  const r = await load(file, o);
  if (r.ok) return r.data;
  if (r.reason === 'corrupt') await moveAside(file, o.event);
  // A transient read error must not turn into "mutate the empty default and overwrite a good file".
  if (r.reason === 'unreadable' && forUpdate) throw new Error('STORE_UNREADABLE');
  return o.empty();
}

/** Missing -> empty. Corrupt -> moved to `<file>.corrupt-<ts>` (re-checked inside the file's queue) and empty. Other read errors -> empty. */
export async function readJson<T>(file: string, o: JsonStoreOpts<T>): Promise<T> {
  const r = await load(file, o);
  if (r.ok) return r.data;
  if (r.reason === 'corrupt') {
    // A queued writer may have replaced the file since we read it: re-check before moving anything.
    return enqueue(file, () => loadMovingCorrupt(file, o));
  }
  return o.empty();
}

/** Atomic write: tmp file (mode 600) renamed over the target; folder created with mode 700. */
export async function writeJson(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

/**
 * Queued read-modify-write. `mutate` edits the document in place or returns a replacement;
 * if it throws nothing is written. Resolves with the document that was written.
 */
export function updateJson<T>(
  file: string, o: JsonStoreOpts<T>, mutate: (doc: T) => T | void | Promise<T | void>,
): Promise<T> {
  return enqueue(file, async () => {
    const doc = await loadMovingCorrupt(file, o, true);
    const out = (await mutate(doc)) ?? doc;
    await writeJson(file, out);
    return out as T;
  });
}
