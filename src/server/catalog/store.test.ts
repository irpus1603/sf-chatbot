import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '@/server/config';
import {
  addReport, deleteSkill, readCatalog, RecordObjects, removeReport, ReportPatch, setRecordObjects,
  SkillInput, toId15, updateReport, upsertSkill,
} from './store';

let dir: string;
const mk = () => ({ dataDir: dir, tokenKey: randomBytes(32) }) as Config;
const file = () => path.join(dir, 'settings', 'catalog.json');
const rid = (i: number) => `00OAB00000${String(i).padStart(5, '0')}`; // 15 chars
const skill = (n = 'S') => ({ name: n, whenToUse: 'when', reportIds: [rid(1)], instructions: 'do it', enabled: true });

beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'catalog-')); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('catalog store', () => {
  it('reads an empty catalog when there is no file', async () => {
    expect(await readCatalog(mk())).toEqual({ version: 1, reports: {}, skills: {}, records: { objects: {} } });
  });

  it('updateReport sets notes and enabled and records who and when', async () => {
    const c = mk();
    const cat = await updateReport(c, 'actor1', rid(1), { notes: 'hello' });
    expect(cat.reports[rid(1)]).toMatchObject({ enabled: true, notes: 'hello', added: false, updatedBy: 'actor1' });
    expect(typeof cat.reports[rid(1)].updatedAt).toBe('number');
    const cat2 = await updateReport(c, 'actor2', rid(1), { enabled: false });
    expect(cat2.reports[rid(1)]).toMatchObject({ enabled: false, notes: 'hello', updatedBy: 'actor2' });
    expect((await readCatalog(c)).reports[rid(1)].enabled).toBe(false);
  });

  it('writes mode 600', async () => {
    await updateReport(mk(), 'a', rid(1), { notes: 'x' });
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
  });

  it('adds then removes a report', async () => {
    const c = mk();
    const added = await addReport(c, 'a', rid(2));
    expect(added.reports[rid(2)]).toMatchObject({ added: true, enabled: true, notes: '' });
    const removed = await removeReport(c, 'a', rid(2));
    expect(removed.reports[rid(2)]).toBeUndefined();
  });

  it('removing a report that was not added is NOT_ADDED', async () => {
    const c = mk();
    await updateReport(c, 'a', rid(3), { notes: 'n' });
    await expect(removeReport(c, 'a', rid(3))).rejects.toThrow('NOT_ADDED');
    await expect(removeReport(c, 'a', rid(4))).rejects.toThrow('NOT_ADDED');
  });

  it('the 21st added report is LIMIT; re-adding one already added is not', async () => {
    const c = mk();
    for (let i = 1; i <= 20; i++) await addReport(c, 'a', rid(i));
    await expect(addReport(c, 'a', rid(21))).rejects.toThrow('LIMIT');
    await expect(addReport(c, 'a', rid(5))).resolves.toBeDefined();
  });

  it('upserts and deletes skills; the 31st is LIMIT, editing an existing one is not', async () => {
    const c = mk();
    const cat = await upsertSkill(c, 'a', 'one', skill('One'));
    expect(cat.skills.one).toMatchObject({ name: 'One', updatedBy: 'a' });
    for (let i = 2; i <= 30; i++) await upsertSkill(c, 'a', `s${i}`, skill());
    await expect(upsertSkill(c, 'a', 'extra', skill())).rejects.toThrow('LIMIT');
    await expect(upsertSkill(c, 'a', 'one', skill('Renamed'))).resolves.toBeDefined();
    const after = await deleteSkill(c, 'a', 'one');
    expect(after.skills.one).toBeUndefined();
    await expect(upsertSkill(c, 'a', 'extra', skill())).resolves.toBeDefined();
  });

  it('setRecordObjects replaces the objects; 11 objects or 31 fields is LIMIT', async () => {
    const c = mk();
    const cat = await setRecordObjects(c, 'a', { Account: { fields: ['Name'] } });
    expect(cat.records.objects).toEqual({ Account: { fields: ['Name'] } });
    const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`Obj${i}`, { fields: ['Name'] }]));
    await expect(setRecordObjects(c, 'a', eleven)).rejects.toThrow('LIMIT');
    const wide = { Account: { fields: Array.from({ length: 31 }, (_, i) => `F${i}`) } };
    await expect(setRecordObjects(c, 'a', wide)).rejects.toThrow('LIMIT');
    expect((await readCatalog(c)).records.objects).toEqual({ Account: { fields: ['Name'] } });
  });

  it('moves a corrupt file aside and reads as empty', async () => {
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(file(), '{not json');
    expect((await readCatalog(mk())).reports).toEqual({});
    const names = await fs.readdir(path.dirname(file()));
    expect(names.some((n) => n.startsWith('catalog.json.corrupt-'))).toBe(true);
    expect(names).not.toContain('catalog.json');
  });

  it('caches reads for 5 seconds and clears the cache on write', async () => {
    const c = mk();
    await updateReport(c, 'a', rid(1), { notes: 'one' });
    expect((await readCatalog(c)).reports[rid(1)].notes).toBe('one');
    const cur = JSON.parse(await fs.readFile(file(), 'utf8'));
    cur.reports[rid(1)].notes = 'edited behind our back';
    await fs.writeFile(file(), JSON.stringify(cur));
    expect((await readCatalog(c)).reports[rid(1)].notes).toBe('one'); // cached
    await updateReport(c, 'a', rid(1), { enabled: false });
    expect((await readCatalog(c)).reports[rid(1)].notes).toBe('edited behind our back'); // cleared by the write
  });

  it('concurrent updates do not lose each other', async () => {
    const c = mk();
    await Promise.all(Array.from({ length: 10 }, (_, i) => updateReport(c, 'a', rid(i + 1), { notes: `n${i}` })));
    expect(Object.keys((await readCatalog(c)).reports)).toHaveLength(10);
  });
});

describe('toId15', () => {
  it('takes the first 15 chars of a bare id or the id in a Report URL', () => {
    expect(toId15('https://x.lightning.force.com/lightning/r/Report/00OAB000001abcDEFG/view')).toBe('00OAB000001abcD');
    expect(toId15('00OAB000001abcDEFG')).toBe('00OAB000001abcD');
    expect(toId15('  00OAB000001abcD ')).toBe('00OAB000001abcD');
    expect(toId15('https://x.my.salesforce.com/00OAB000001abcD')).toBeNull();
    expect(toId15('nope')).toBeNull();
    expect(toId15('')).toBeNull();
  });
});

describe('schemas', () => {
  it('ReportPatch bounds notes to 1000', () => {
    expect(ReportPatch.safeParse({ notes: 'x'.repeat(1000) }).success).toBe(true);
    expect(ReportPatch.safeParse({ notes: 'x'.repeat(1001) }).success).toBe(false);
    expect(ReportPatch.safeParse({ enabled: 'yes' }).success).toBe(false);
  });

  it('SkillInput enforces slug, lengths and 1-5 report ids', () => {
    const ok = { slug: 'my-skill', ...skill() };
    expect(SkillInput.safeParse(ok).success).toBe(true);
    expect(SkillInput.safeParse({ ...ok, slug: 'Bad Slug' }).success).toBe(false);
    expect(SkillInput.safeParse({ ...ok, slug: 'a'.repeat(41) }).success).toBe(false);
    expect(SkillInput.safeParse({ ...ok, name: '' }).success).toBe(false);
    expect(SkillInput.safeParse({ ...ok, name: 'x'.repeat(81) }).success).toBe(false);
    expect(SkillInput.safeParse({ ...ok, whenToUse: 'x'.repeat(301) }).success).toBe(false);
    expect(SkillInput.safeParse({ ...ok, instructions: 'x'.repeat(2001) }).success).toBe(false);
    expect(SkillInput.safeParse({ ...ok, reportIds: [] }).success).toBe(false);
    expect(SkillInput.safeParse({ ...ok, reportIds: [1, 2, 3, 4, 5, 6].map(rid) }).success).toBe(false);
    expect(SkillInput.safeParse({ ...ok, reportIds: ['short'] }).success).toBe(false);
  });

  it('RecordObjects accepts API names only', () => {
    expect(RecordObjects.safeParse({ Account: { fields: ['Name', 'My_Field__c'] } }).success).toBe(true);
    expect(RecordObjects.safeParse({ 'Bad Name': { fields: ['Name'] } }).success).toBe(false);
    expect(RecordObjects.safeParse({ Account: { fields: ['1bad'] } }).success).toBe(false);
  });
});
