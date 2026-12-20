import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readJson, updateJson, writeJson, type JsonStoreOpts } from './jsonFile';

vi.mock('@/server/log', () => ({ log: { info: () => undefined } }));

type Doc = { version: 1; n: number };
const opts: JsonStoreOpts<Doc> = {
  event: 't',
  empty: () => ({ version: 1, n: 0 }),
  parse: (j) => {
    const d = j as Partial<Doc> | null;
    return d && d.version === 1 && typeof d.n === 'number' ? { version: 1, n: d.n } : null;
  },
};
let dir: string;
let file: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jf-')); file = path.join(dir, 'sub', 'a.json'); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('jsonFile', () => {
  it('missing file reads as the default', async () => {
    expect(await readJson(file, opts)).toEqual({ version: 1, n: 0 });
  });

  it('writes atomically with mode 600 in a 700 folder, leaving no tmp files', async () => {
    await writeJson(file, { version: 1, n: 3 });
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    expect(await fs.readdir(path.dirname(file))).toEqual(['a.json']);
    expect(await readJson(file, opts)).toEqual({ version: 1, n: 3 });
  });

  it('moves corrupt or invalid content aside and reads the default', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{nope');
    expect(await readJson(file, opts)).toEqual({ version: 1, n: 0 });
    let names = await fs.readdir(path.dirname(file));
    expect(names.filter((n) => n.startsWith('a.json.corrupt-'))).toHaveLength(1);
    expect(names).not.toContain('a.json');
    await fs.writeFile(file, JSON.stringify({ version: 2 }));
    expect(await readJson(file, opts)).toEqual({ version: 1, n: 0 });
    names = await fs.readdir(path.dirname(file));
    expect(names).not.toContain('a.json');
  });

  it('other read errors read as the default and keep the file', async () => {
    await fs.mkdir(file, { recursive: true }); // a directory: readFile fails with EISDIR
    expect(await readJson(file, opts)).toEqual({ version: 1, n: 0 });
    expect((await fs.stat(file)).isDirectory()).toBe(true);
  });

  it('update rejects on an unreadable file and writes nothing', async () => {
    await fs.mkdir(file, { recursive: true }); // EISDIR
    await expect(updateJson(file, opts, (d) => { d.n = 1; })).rejects.toThrow('STORE_UNREADABLE');
    expect((await fs.stat(file)).isDirectory()).toBe(true);
    expect((await fs.readdir(path.dirname(file))).filter((n) => n !== 'a.json')).toEqual([]);
  });

  it('serialises concurrent updates on one file', async () => {
    await Promise.all(Array.from({ length: 20 }, () => updateJson(file, opts, (d) => { d.n += 1; })));
    expect((await readJson(file, opts)).n).toBe(20);
  });

  it('a failing update writes nothing and does not block the queue', async () => {
    await updateJson(file, opts, (d) => { d.n = 1; });
    await expect(updateJson(file, opts, (d) => { d.n = 99; throw new Error('X'); })).rejects.toThrow('X');
    await updateJson(file, opts, (d) => { d.n += 1; });
    expect((await readJson(file, opts)).n).toBe(2);
  });

  it('update can return a replacement document', async () => {
    const out = await updateJson(file, opts, () => ({ version: 1 as const, n: 7 }));
    expect(out.n).toBe(7);
    expect((await readJson(file, opts)).n).toBe(7);
  });

  it('a reader that saw corrupt content does not move aside a file a writer has since replaced', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{nope');
    const reads = Promise.all([readJson(file, opts), readJson(file, opts)]);
    const upd = updateJson(file, opts, (d) => { d.n = 5; });
    await Promise.all([reads, upd]);
    expect((await readJson(file, opts)).n).toBe(5);
    expect(await fs.readdir(path.dirname(file))).toContain('a.json');
  });

  it('update on a corrupt file starts from the default and keeps the corrupt copy', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'garbage');
    await updateJson(file, opts, (d) => { d.n = 4; });
    const names = await fs.readdir(path.dirname(file));
    expect(names.some((n) => n.startsWith('a.json.corrupt-'))).toBe(true);
    expect((await readJson(file, opts)).n).toBe(4);
  });
});
