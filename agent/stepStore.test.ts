import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStepStore } from './stepStore';

let dir: string;
let file: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'steps-')); file = path.join(dir, 'approval-steps.json'); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });
const steps = [{ name: 'S1', label: 'One', conditional: false }];
const DAY = 86400000;

describe('stepStore', () => {
  it('round trips', async () => {
    const s = createStepStore(file);
    expect(await s.get('Quote.A')).toBeNull();
    await s.put('Quote.A', steps);
    expect(await s.get('Quote.A')).toEqual(steps);
  });
  it('expires after 7 days', async () => {
    let t = 1000;
    const s = createStepStore(file, () => t);
    await s.put('Quote.A', steps);
    t = 1000 + 7 * DAY;
    expect(await s.get('Quote.A')).toEqual(steps);
    t = 1000 + 7 * DAY + 1;
    expect(await s.get('Quote.A')).toBeNull();
  });
  it('corrupt file gives null and put works', async () => {
    await fs.writeFile(file, '{nope');
    const s = createStepStore(file);
    expect(await s.get('Quote.A')).toBeNull();
    await s.put('Quote.A', steps);
    expect(await s.get('Quote.A')).toEqual(steps);
  });
  it('file mode 600', async () => {
    await createStepStore(file).put('Quote.A', steps);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });
  it('drops oldest beyond 500', async () => {
    let t = 1;
    const s = createStepStore(file, () => t++);
    for (let i = 0; i < 501; i++) await s.put(`Quote.K${i}`, steps);
    expect(await s.get('Quote.K0')).toBeNull();
    expect(await s.get('Quote.K1')).toEqual(steps);
    expect(await s.get('Quote.K500')).toEqual(steps);
    expect(Object.keys(JSON.parse(await fs.readFile(file, 'utf8')))).toHaveLength(500);
  });
  it('two instances on one file keep both concurrent puts', async () => {
    const a = createStepStore(file);
    const b = createStepStore(file);
    await Promise.all([a.put('Quote.A', steps), b.put('Quote.B', steps)]);
    expect(await a.get('Quote.A')).toEqual(steps);
    expect(await a.get('Quote.B')).toEqual(steps);
  });
  it('rejects bad keys', async () => {
    const s = createStepStore(file);
    await expect(s.put("Quote.x'y", steps)).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
    await expect(s.get('bad')).rejects.toMatchObject({ code: 'INVALID_TOOL_INPUT' });
  });
});
