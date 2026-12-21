import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import type { LlmSelection } from '@/lib/providers';
import { getSavedSelection, readSettingsView, resolveEffectiveSelection, updateProvider } from './settings';

let dir: string;
let tokenKey: Buffer;
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
const PEM_FRAGMENT = PEM.split('\n')[1];
const KEY = 'sk-test-ABCDEFGH-1234567890wxyz';
const ENV: LlmSelection = { provider: 'openai', model: 'env-model', apiKey: 'env-dummy' };

function mk(over: Partial<Config> = {}): Config {
  return { dataDir: dir, tokenKey, envLlm: null, adminUsers: [], ...over } as Config;
}
const file = () => path.join(dir, 'settings', 'llm.json');

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'llm-settings-'));
  tokenKey = randomBytes(32);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('llm settings store', () => {
  it('missing file: source is env when envLlm set, else none', async () => {
    const a = await readSettingsView(mk({ envLlm: ENV }));
    expect(a).toMatchObject({ active: null, source: 'env', activeProblem: null, effective: { provider: 'openai', model: 'env-model' } });
    const b = await readSettingsView(mk());
    expect(b).toMatchObject({ source: 'none', effective: null, activeProblem: null });
    expect(Object.keys(b.providers)).toEqual(['openai', 'anthropic', 'gemini', 'deepseek', 'sahabat', 'custom', 'vertex']);
  });

  it('saves sealed key, shows last4, writes with 600/700 modes', async () => {
    const c = mk();
    const r = await updateProvider(c, 'u1', { provider: 'anthropic', model: 'claude-x', apiKey: KEY, makeActive: true });
    expect(r.changed.sort()).toEqual(['active', 'key', 'model']);
    const v = await readSettingsView(c);
    expect(v).toMatchObject({ active: 'anthropic', source: 'settings', effective: { provider: 'anthropic', model: 'claude-x' } });
    expect(v.providers.anthropic).toMatchObject({ model: 'claude-x', hasKey: true, keyLast4: KEY.slice(-4) });
    expect(JSON.stringify(v)).not.toContain(KEY);
    const raw = await fs.readFile(file(), 'utf8');
    expect(raw).not.toContain(KEY);
    expect(raw).not.toContain(KEY.slice(0, 8));
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
    expect((await fs.stat(path.dirname(file()))).mode & 0o777).toBe(0o700);
    expect(await getSavedSelection(c, 'anthropic')).toEqual({ provider: 'anthropic', model: 'claude-x', apiKey: KEY });
    expect(await resolveEffectiveSelection(c)).toEqual({ provider: 'anthropic', model: 'claude-x', apiKey: KEY });
  });

  it('model-only update keeps the existing key; clearKey removes it', async () => {
    const c = mk();
    await updateProvider(c, 'u1', { provider: 'openai', model: 'm1', apiKey: KEY });
    const r = await updateProvider(c, 'u1', { provider: 'openai', model: 'm2' });
    expect(r.changed).toEqual(['model']);
    expect((await getSavedSelection(c, 'openai'))?.apiKey).toBe(KEY);
    const r2 = await updateProvider(c, 'u1', { provider: 'openai', clearKey: true });
    expect(r2.changed).toEqual(['key']);
    expect((await readSettingsView(c)).providers.openai).toMatchObject({ model: 'm2', hasKey: false });
    expect(await getSavedSelection(c, 'openai')).toBeNull();
  });

  it('makeActive on an incomplete provider throws INCOMPLETE and writes nothing', async () => {
    await expect(updateProvider(mk(), 'u1', { provider: 'openai', model: 'm', makeActive: true })).rejects.toThrow('INCOMPLETE');
    await expect(fs.stat(file())).rejects.toThrow();
  });

  it('clearing the active provider key gives incomplete and falls back to env', async () => {
    const c = mk({ envLlm: ENV });
    await updateProvider(c, 'u1', { provider: 'openai', model: 'm', apiKey: KEY, makeActive: true });
    await updateProvider(c, 'u1', { provider: 'openai', clearKey: true });
    const v = await readSettingsView(c);
    expect(v).toMatchObject({ active: 'openai', source: 'env', activeProblem: 'incomplete' });
    expect(await resolveEffectiveSelection(c)).toEqual(ENV);
  });

  it('rotated token key: unreadable, falls back, never throws, logs without secrets', async () => {
    await updateProvider(mk(), 'u1', { provider: 'openai', model: 'm', apiKey: KEY, makeActive: true });
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const other = mk({ tokenKey: randomBytes(32), envLlm: ENV });
    const v = await readSettingsView(other);
    expect(v).toMatchObject({ active: 'openai', source: 'env', activeProblem: 'unreadable' });
    expect(v.providers.openai.hasKey).toBe(true);
    expect(await resolveEffectiveSelection(other)).toEqual(ENV);
    expect(await getSavedSelection(other, 'openai')).toBeNull();
    expect(await resolveEffectiveSelection(mk({ tokenKey: randomBytes(32) }))).toBeNull();
    const logged = out.mock.calls.map((c) => String(c[0])).join('');
    expect(logged).toContain('llm_settings_unreadable');
    expect(logged).not.toContain(KEY);
  });

  it('corrupt JSON is treated like a missing file', async () => {
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(file(), '{not json');
    expect(await readSettingsView(mk({ envLlm: ENV }))).toMatchObject({ active: null, source: 'env' });
    expect(await resolveEffectiveSelection(mk())).toBeNull();
    await updateProvider(mk(), 'u1', { provider: 'openai', model: 'm', apiKey: KEY });
    expect((await readSettingsView(mk())).providers.openai.hasKey).toBe(true);
  });

  it('custom with baseUrl and no key can be made active', async () => {
    const c = mk();
    await updateProvider(c, 'u1', { provider: 'custom', model: 'm', baseUrl: 'http://10.0.0.5:8000/v1', makeActive: true });
    expect(await resolveEffectiveSelection(c)).toEqual({ provider: 'custom', model: 'm', apiKey: '', baseUrl: 'http://10.0.0.5:8000/v1' });
    expect((await readSettingsView(c)).providers.custom).toMatchObject({ baseUrl: 'http://10.0.0.5:8000/v1', hasKey: false });
  });

  it('custom with a non-http base URL is incomplete; baseUrl ignored for other providers', async () => {
    await expect(updateProvider(mk(), 'u1', { provider: 'custom', model: 'm', baseUrl: 'ftp://h', makeActive: true })).rejects.toThrow('INCOMPLETE');
    const c = mk();
    await updateProvider(c, 'u1', { provider: 'openai', model: 'm', apiKey: KEY, baseUrl: 'http://x' });
    expect((await readSettingsView(c)).providers.openai.baseUrl).toBeUndefined();
  });
  it('F1: an unreadable settings path counts as no settings; reads log without details; save fails and destroys nothing', async () => {
    await fs.mkdir(file(), { recursive: true });
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const c = mk({ envLlm: ENV });
    expect(await readSettingsView(c)).toMatchObject({ active: null, source: 'env', activeProblem: null });
    expect(await readSettingsView(mk())).toMatchObject({ source: 'none' });
    expect(await resolveEffectiveSelection(c)).toEqual(ENV);
    expect(await getSavedSelection(c, 'openai')).toBeNull();
    const logged = out.mock.calls.map((x) => String(x[0])).join('');
    expect(logged).toContain('llm_settings_unreadable');
    expect(logged).not.toContain('EISDIR');
    await expect(updateProvider(c, 'u1', { provider: 'openai', model: 'm', apiKey: KEY })).rejects.toThrow();
    expect((await fs.stat(file())).isDirectory()).toBe(true);
  });

  it('F2: a corrupt file is moved aside (mode 600) before the next save writes a fresh one', async () => {
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(file(), '{not json', { mode: 0o644 });
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await updateProvider(mk(), 'u1', { provider: 'openai', model: 'm', apiKey: KEY });
    const names = (await fs.readdir(path.dirname(file()))).filter((n) => n.startsWith('llm.json.corrupt-'));
    expect(names).toHaveLength(1);
    const moved = path.join(path.dirname(file()), names[0]);
    expect(await fs.readFile(moved, 'utf8')).toBe('{not json');
    expect((await fs.stat(moved)).mode & 0o777).toBe(0o600);
    expect((await readSettingsView(mk())).providers.openai.hasKey).toBe(true);
    expect(out.mock.calls.map((x) => String(x[0])).join('')).toContain('llm_settings_corrupt_moved');
  });

  it('F3: changing the custom base URL without a new key clears the saved key; same URL or new key keeps it', async () => {
    const c = mk();
    await updateProvider(c, 'u1', { provider: 'custom', model: 'm', baseUrl: 'http://a.local/v1', apiKey: KEY });
    await updateProvider(c, 'u1', { provider: 'custom', baseUrl: 'http://a.local/v1' });
    expect((await readSettingsView(c)).providers.custom.hasKey).toBe(true);
    const r = await updateProvider(c, 'u1', { provider: 'custom', baseUrl: 'http://b.local/v1' });
    expect(r.changed.sort()).toEqual(['baseUrl', 'key']);
    expect((await readSettingsView(c)).providers.custom).toMatchObject({ baseUrl: 'http://b.local/v1', hasKey: false });
    expect(await fs.readFile(file(), 'utf8')).not.toContain('keySealed');
    await updateProvider(c, 'u1', { provider: 'custom', apiKey: KEY });
    await updateProvider(c, 'u1', { provider: 'custom', baseUrl: 'http://c.local/v1', apiKey: KEY });
    expect((await getSavedSelection(c, 'custom'))).toMatchObject({ baseUrl: 'http://c.local/v1', apiKey: KEY });
  });

  describe('vertex', () => {
    const SA = JSON.stringify({ type: 'service_account', project_id: 'proj-1', client_email: 'a@proj-1.iam.gserviceaccount.com', private_key: PEM, private_key_id: 'abcdef123456WXYZ' });

    it('seals the JSON, keeps private_key out of the file, keyLast4 is the last 4 of private_key_id', async () => {
      const c = mk();
      await updateProvider(c, 'u1', { provider: 'vertex', model: 'gemini-2.5-flash', apiKey: SA, region: 'asia-southeast2' });
      const raw = await fs.readFile(file(), 'utf8');
      expect(raw).not.toContain('private_key');
      expect(raw).not.toContain(PEM_FRAGMENT);
      const v = (await readSettingsView(c)).providers.vertex;
      expect(v).toMatchObject({ hasKey: true, keyLast4: 'WXYZ', region: 'asia-southeast2', model: 'gemini-2.5-flash' });
      expect(await getSavedSelection(c, 'vertex')).toMatchObject({ provider: 'vertex', apiKey: SA, region: 'asia-southeast2' });
    });

    it('saving only the model keeps the sealed key', async () => {
      const c = mk();
      await updateProvider(c, 'u1', { provider: 'vertex', model: 'm1', apiKey: SA });
      const before = JSON.parse(await fs.readFile(file(), 'utf8')).providers.vertex.keySealed;
      await updateProvider(c, 'u1', { provider: 'vertex', model: 'm2' });
      await updateProvider(c, 'u1', { provider: 'vertex', region: 'us-central1' });
      const after = JSON.parse(await fs.readFile(file(), 'utf8')).providers.vertex;
      expect(after.keySealed).toBe(before);
      expect(after).toMatchObject({ model: 'm2', region: 'us-central1', keyLast4: 'WXYZ' });
    });

    it('an invalid service account throws SA_INVALID:<field> and saves nothing', async () => {
      const bad = JSON.stringify({ type: 'service_account', project_id: 'p', client_email: 'e', private_key_id: 'abcdefgh' });
      await expect(updateProvider(mk(), 'u1', { provider: 'vertex', model: 'm', apiKey: bad })).rejects.toThrow('SA_INVALID:private_key');
      await expect(fs.readFile(file(), 'utf8')).rejects.toThrow();
    });

    it('effective selection defaults region to global; region is ignored for other providers', async () => {
      const c = mk();
      await updateProvider(c, 'u1', { provider: 'vertex', model: 'm', apiKey: SA, makeActive: true });
      expect(await resolveEffectiveSelection(c)).toMatchObject({ provider: 'vertex', region: 'global' });
      await updateProvider(c, 'u1', { provider: 'openai', model: 'm', apiKey: KEY, region: 'us-central1' });
      expect((await readSettingsView(c)).providers.openai.region).toBeUndefined();
    });
  });
});
