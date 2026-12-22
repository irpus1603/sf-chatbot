// Small shared file store for approval step order (no secrets): { key: { savedAt, steps } }, mode 600, 7-day reuse.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../src/server/types';
import { FULL_NAME_RE, type PlannedStep } from './metadataRead';

const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_KEYS = 500;

type Entry = { savedAt: number; steps: PlannedStep[] };

function checkKey(key: string): void {
  if (!FULL_NAME_RE.test(key)) throw new AppError('INVALID_TOOL_INPUT', 'invalid key');
}

function validSteps(v: unknown): v is PlannedStep[] {
  return (
    Array.isArray(v) &&
    v.every((s) => s && typeof s.name === 'string' && typeof s.label === 'string' && typeof s.conditional === 'boolean')
  );
}

async function load(file: string): Promise<Record<string, Entry>> {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    const out: Record<string, Entry> = {};
    for (const [k, e] of Object.entries<any>(data)) {
      if (e && typeof e.savedAt === 'number' && validSteps(e.steps)) out[k] = { savedAt: e.savedAt, steps: e.steps };
    }
    return out;
  } catch {
    return {};
  }
}

// One write chain per file path, shared by every store instance on that file.
const chains = new Map<string, Promise<unknown>>();

export function createStepStore(file: string, now: () => number = () => Date.now()) {
  async function doPut(key: string, steps: PlannedStep[]): Promise<void> {
    const all = await load(file);
    delete all[key];
    all[key] = { savedAt: now(), steps: steps.map((s) => ({ name: s.name, label: s.label, conditional: s.conditional })) };
    const keys = Object.keys(all).sort((a, b) => all[a].savedAt - all[b].savedAt);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_KEYS))) delete all[k];
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(all), { mode: 0o600 });
      await fs.chmod(tmp, 0o600);
      await fs.rename(tmp, file);
    } catch (e) {
      await fs.rm(tmp, { force: true });
      throw e;
    }
  }

  return {
    async get(key: string): Promise<PlannedStep[] | null> {
      checkKey(key);
      const e = (await load(file))[key];
      if (!e || now() - e.savedAt > TTL_MS) return null;
      return e.steps;
    },
    async put(key: string, steps: PlannedStep[]): Promise<void> {
      checkKey(key);
      const id = path.resolve(file);
      const run = (chains.get(id) ?? Promise.resolve()).then(() => doPut(key, steps));
      chains.set(id, run.catch(() => undefined));
      await run;
    },
  };
}
