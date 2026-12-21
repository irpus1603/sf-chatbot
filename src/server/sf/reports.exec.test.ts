// listReports end to end through runSf with a fake `sf` process (no real CLI, no org).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import summary from './__fixtures__/describe-summary.json';

type Cb = (err: unknown, out?: { stdout: string; stderr: string }) => void;
const sf = vi.hoisted(() => ({ handler: (() => ({ stdout: '' })) as (args: string[]) => { stdout: string } | { fail: { stdout: string; stderr: string } } }));
vi.mock('node:child_process', () => ({
  execFile: (_file: string, args: string[], _opts: unknown, cb: Cb) => {
    const r = sf.handler(args);
    if ('fail' in r) cb(Object.assign(new Error('exit 1'), { code: 1, ...r.fail }));
    else cb(null, { stdout: r.stdout, stderr: '' });
  },
}));

import { clearReportCache, listReports } from './reports';

const OK = '00OMS000000DluJ2AS';
const DENIED = '00OMS000000DluK2AS';
const rest = (statusCode: number, body: unknown) =>
  JSON.stringify({ status: statusCode >= 400 ? 1 : 0, result: { statusCode, headers: {}, body }, warnings: [] });

let cfg: Config;
beforeEach(async () => {
  clearReportCache();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cb-rep-'));
  cfg = { sfBin: 'sf', sfTransport: 'cli', dataDir, sfHomeRoot: path.join(dataDir, 'sfhome'), sfApiVersion: 'v62.0', chatbotFolders: ['AI Chatbot'] } as unknown as Config;
});

it('skips a report the user may not open (403 FORBIDDEN) and keeps the rest', async () => {
  sf.handler = (args) => {
    if (args[1] === 'login') return { stdout: '{"status":0,"result":{}}' };
    if (args[0] === 'data') {
      return {
        stdout: JSON.stringify({ status: 0, result: { records: [
          { Id: OK, Name: 'A', Description: null, FolderName: 'AI Chatbot' },
          { Id: DENIED, Name: 'B', Description: null, FolderName: 'AI Chatbot' },
        ] } }),
      };
    }
    if (args[3].includes(DENIED)) {
      return { fail: { stdout: rest(403, [{ errorCode: 'FORBIDDEN', message: "You don't have sufficient privileges to perform this operation." }]), stderr: '' } };
    }
    return { stdout: rest(200, summary) };
  };
  const reports = await listReports(cfg, { userId: 'u-forbidden', instanceUrl: 'https://example.my.salesforce.com', accessToken: 't' });
  expect(reports.map((r) => r.id.slice(0, 15))).toEqual([summary.reportMetadata.id.slice(0, 15)]);
});
