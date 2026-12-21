import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PROVIDER_IDS, isCompleteSelection, type LlmSelection, type ProviderId } from '@/lib/providers';
import type { Config } from '@/server/config';
import { open, seal } from '@/server/crypto';
import { log } from '@/server/log';
import { parseServiceAccount } from '@/server/llm/vertex';

type StoredProvider = {
  model: string;
  baseUrl?: string;
  region?: string;
  keySealed?: string;
  keyLast4?: string;
  updatedAt: number;
  updatedBy: string;
};
type StoredFile = { version: 1; active: ProviderId | null; providers: Partial<Record<ProviderId, StoredProvider>> };

export type ProviderView = { model: string; baseUrl?: string; region?: string; hasKey: boolean; keyLast4?: string; updatedAt?: number };
export type SettingsView = {
  active: ProviderId | null;
  source: 'settings' | 'env' | 'none';
  activeProblem: 'incomplete' | 'unreadable' | null;
  effective: { provider: ProviderId; model: string } | null;
  providers: Record<ProviderId, ProviderView>;
};
export type UpdateInput = {
  provider: ProviderId;
  model?: string;
  baseUrl?: string | null;
  region?: string;
  apiKey?: string;
  clearKey?: boolean;
  makeActive?: boolean;
};

const fileFor = (cfg: Config) => path.join(cfg.dataDir, 'settings', 'llm.json');
const empty = (): StoredFile => ({ version: 1, active: null, providers: {} });

type ReadState = 'ok' | 'missing' | 'corrupt';

/** Reads the file fresh. Corrupt JSON reads as no settings. With strict, any other read error throws. */
async function readState(cfg: Config, strict: boolean): Promise<{ data: StoredFile; state: ReadState }> {
  let raw: string;
  try {
    raw = await fs.readFile(fileFor(cfg), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { data: empty(), state: 'missing' };
    if (strict) throw e;
    log.info({ event: 'llm_settings_unreadable' });
    return { data: empty(), state: 'missing' };
  }
  try {
    const j = JSON.parse(raw) as Partial<StoredFile>;
    if (!j || typeof j !== 'object' || j.version !== 1 || typeof j.providers !== 'object' || !j.providers) return { data: empty(), state: 'corrupt' };
    const active = PROVIDER_IDS.includes(j.active as ProviderId) ? (j.active as ProviderId) : null;
    return { data: { version: 1, active, providers: j.providers }, state: 'ok' };
  } catch {
    return { data: empty(), state: 'corrupt' };
  }
}
const readFile = async (cfg: Config) => (await readState(cfg, false)).data;

async function writeFile(cfg: Config, data: StoredFile): Promise<void> {
  const file = fileFor(cfg);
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

/** The usable selection for a stored provider, or why not. Never throws on a bad key. */
function toSelection(cfg: Config, id: ProviderId, p: StoredProvider | undefined):
  { sel: LlmSelection | null; problem: 'incomplete' | 'unreadable' | null } {
  if (!p) return { sel: null, problem: 'incomplete' };
  let apiKey = '';
  if (p.keySealed) {
    try {
      apiKey = open(p.keySealed, cfg.tokenKey);
    } catch {
      log.info({ event: 'llm_settings_unreadable' });
      return { sel: null, problem: 'unreadable' };
    }
  }
  const sel: LlmSelection = { provider: id, model: p.model, apiKey };
  if (id === 'custom' && p.baseUrl) sel.baseUrl = p.baseUrl;
  if (id === 'vertex') sel.region = p.region ?? 'global';
  return isCompleteSelection(sel) ? { sel, problem: null } : { sel: null, problem: 'incomplete' };
}

export async function getSavedSelection(cfg: Config, provider: ProviderId): Promise<LlmSelection | null> {
  const f = await readFile(cfg);
  return toSelection(cfg, provider, f.providers[provider]).sel;
}

export async function resolveEffectiveSelection(cfg: Config): Promise<LlmSelection | null> {
  const f = await readFile(cfg);
  if (f.active) {
    const { sel } = toSelection(cfg, f.active, f.providers[f.active]);
    if (sel) return sel;
  }
  return cfg.envLlm;
}

export async function readSettingsView(cfg: Config): Promise<SettingsView> {
  const f = await readFile(cfg);
  const providers = {} as Record<ProviderId, ProviderView>;
  for (const id of PROVIDER_IDS) {
    const p = f.providers[id];
    const v: ProviderView = { model: p?.model ?? '', hasKey: !!p?.keySealed };
    if (id === 'custom' && p?.baseUrl) v.baseUrl = p.baseUrl;
    if (id === 'vertex' && p?.region) v.region = p.region;
    if (p?.keySealed && p.keyLast4) v.keyLast4 = p.keyLast4;
    if (p) v.updatedAt = p.updatedAt;
    providers[id] = v;
  }
  let activeProblem: SettingsView['activeProblem'] = null;
  let effective: LlmSelection | null = null;
  let source: SettingsView['source'] = 'none';
  if (f.active) {
    const r = toSelection(cfg, f.active, f.providers[f.active]);
    activeProblem = r.problem;
    if (r.sel) { effective = r.sel; source = 'settings'; }
  }
  if (!effective && cfg.envLlm) { effective = cfg.envLlm; source = 'env'; }
  return {
    active: f.active,
    source,
    activeProblem,
    effective: effective ? { provider: effective.provider, model: effective.model } : null,
    providers,
  };
}

let chain: Promise<unknown> = Promise.resolve();

/** Serialised so two concurrent saves cannot lose each other's change. */
export function updateProvider(cfg: Config, userId: string, input: UpdateInput): Promise<{ changed: ('model' | 'baseUrl' | 'region' | 'key' | 'active')[] }> {
  const run = chain.then(() => doUpdate(cfg, userId, input));
  chain = run.catch(() => undefined);
  return run;
}

async function doUpdate(cfg: Config, userId: string, input: UpdateInput) {
  const id = input.provider;
  const { data: f, state } = await readState(cfg, true);
  const prev = f.providers[id];
  const next: StoredProvider = { model: prev?.model ?? '', updatedAt: Date.now(), updatedBy: userId };
  if (prev?.baseUrl) next.baseUrl = prev.baseUrl;
  if (prev?.region) next.region = prev.region;
  if (prev?.keySealed) next.keySealed = prev.keySealed;
  if (prev?.keyLast4) next.keyLast4 = prev.keyLast4;
  const changed: ('model' | 'baseUrl' | 'region' | 'key' | 'active')[] = [];

  if (input.model !== undefined && input.model !== next.model) { next.model = input.model; changed.push('model'); }
  if (id === 'custom' && input.baseUrl !== undefined) {
    const nb = input.baseUrl || undefined;
    if (nb !== next.baseUrl) {
      if (nb) next.baseUrl = nb; else delete next.baseUrl;
      changed.push('baseUrl');
      // The key was entered for the old endpoint; do not send it to another host.
      if (!input.apiKey && next.keySealed) {
        delete next.keySealed;
        delete next.keyLast4;
        changed.push('key');
      }
    }
  }
  if (id === 'vertex' && input.region !== undefined && input.region !== next.region) { next.region = input.region; changed.push('region'); }
  let plainKey: string | undefined;
  if (input.apiKey) {
    // Throws Error('SA_INVALID:<field>') before anything is stored; the message never holds values.
    const last4 = id === 'vertex' ? parseServiceAccount(input.apiKey).private_key_id.slice(-4) : input.apiKey.slice(-4);
    plainKey = input.apiKey;
    next.keySealed = seal(input.apiKey, cfg.tokenKey);
    next.keyLast4 = last4;
    changed.push('key');
  } else if (input.clearKey && next.keySealed) {
    delete next.keySealed;
    delete next.keyLast4;
    changed.push('key');
  }

  if (input.makeActive) {
    let apiKey = plainKey ?? '';
    if (plainKey === undefined && next.keySealed) {
      try { apiKey = open(next.keySealed, cfg.tokenKey); } catch { throw new Error('INCOMPLETE'); }
    }
    const sel: LlmSelection = { provider: id, model: next.model, apiKey };
    if (id === 'custom' && next.baseUrl) sel.baseUrl = next.baseUrl;
    if (id === 'vertex') sel.region = next.region ?? 'global';
    if (!isCompleteSelection(sel)) throw new Error('INCOMPLETE');
    if (f.active !== id) { f.active = id; changed.push('active'); }
  }

  if (changed.length === 0) return { changed };
  f.providers[id] = next;
  if (state === 'corrupt') {
    const file = fileFor(cfg);
    const aside = `${file}.corrupt-${Date.now()}`;
    await fs.rename(file, aside);
    await fs.chmod(aside, 0o600);
    log.info({ event: 'llm_settings_corrupt_moved' });
  }
  await writeFile(cfg, f);
  return { changed };
}
