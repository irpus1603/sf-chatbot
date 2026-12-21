import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config } from '../src/server/config';
import { DEFAULT_SETTINGS, readAgentSettings, writeAgentSettings } from './settings';

let dir: string;
let cfg: Config;
const file = () => path.join(dir, 'agent', 'settings.json');
const base = () => ({ instructions: 'Be brief.', rules: [{ name: ' R1 ', text: ' do x ' }], blockedFields: ['Account.Foo__c'] });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-settings-'));
  cfg = { dataDir: dir } as Config;
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('agent settings', () => {
  it('returns defaults with both rules when the file is missing', async () => {
    const s = await readAgentSettings(cfg);
    expect(s).toEqual(DEFAULT_SETTINGS);
    expect(s.rules.map((r) => r.name)).toEqual(['PO number', 'Sales PIC']);
    s.rules.push({ name: 'x', text: 'y' });
    expect(DEFAULT_SETTINGS.rules).toHaveLength(2);
  });

  it('round-trips and trims', async () => {
    const w = await writeAgentSettings(cfg, 'actor1', { ...base(), version: 9, updatedBy: 'evil' });
    expect(w.version).toBe(1);
    expect(w.updatedBy).toBe('actor1');
    expect(typeof w.updatedAt).toBe('number');
    expect(w.rules).toEqual([{ name: 'R1', text: 'do x' }]);
    expect(await readAgentSettings(cfg)).toEqual(w);
    const mode = (await fs.stat(file())).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('rejects invalid input', async () => {
    const rules = Array.from({ length: 31 }, (_, i) => ({ name: `n${i}`, text: 't' }));
    await expect(writeAgentSettings(cfg, 'a', { ...base(), rules })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(writeAgentSettings(cfg, 'a', { ...base(), instructions: 'x'.repeat(4001) })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(writeAgentSettings(cfg, 'a', { ...base(), blockedFields: ['Account'] })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(writeAgentSettings(cfg, 'a', { ...base(), rules: [{ name: '  ', text: 't' }] })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(writeAgentSettings(cfg, 'a', { ...base(), rules: [{ name: 'n', text: ' ' }] })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(writeAgentSettings(cfg, 'a', 'nope')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses a corrupt file and leaves it untouched', async () => {
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(file(), '{not json');
    await expect(readAgentSettings(cfg)).rejects.toMatchObject({ code: 'SETTINGS_CORRUPT' });
    await expect(writeAgentSettings(cfg, 'a', base())).rejects.toMatchObject({ code: 'SETTINGS_CORRUPT' });
    expect(await fs.readFile(file(), 'utf8')).toBe('{not json');
    await fs.writeFile(file(), JSON.stringify({ version: 2 }));
    await expect(readAgentSettings(cfg)).rejects.toMatchObject({ code: 'SETTINGS_CORRUPT' });
  });

  it('serialises concurrent writes', async () => {
    await Promise.all([
      writeAgentSettings(cfg, 'a', { ...base(), instructions: 'one' }),
      writeAgentSettings(cfg, 'b', { ...base(), instructions: 'two' }),
    ]);
    const parsed = JSON.parse(await fs.readFile(file(), 'utf8'));
    expect(['one', 'two']).toContain(parsed.instructions);
    expect((await readAgentSettings(cfg)).instructions).toBe(parsed.instructions);
  });

  it('technicalInstructions: old file loads as empty, round-trips, caps at 4000', async () => {
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(file(), JSON.stringify({ version: 1, ...base() }));
    expect((await readAgentSettings(cfg)).technicalInstructions).toBe('');
    const w = await writeAgentSettings(cfg, 'a', { ...base(), technicalInstructions: ' Look at flows. ' });
    expect(w.technicalInstructions).toBe('Look at flows.');
    expect((await readAgentSettings(cfg)).technicalInstructions).toBe('Look at flows.');
    await expect(writeAgentSettings(cfg, 'a', { ...base(), technicalInstructions: 'x'.repeat(4001) })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
