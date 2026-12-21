import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Config } from '@/server/config';
import { AppError } from '@/server/types';
import { parseArgs, sfDirect } from './direct';

const cfg = { sfApiVersion: 'v62.0' } as Config;
const ctx = { userId: 'u1', instanceUrl: 'https://org.my.salesforce.com', accessToken: 'TOKEN' };

function fakeFetch(responses: { status: number; body: unknown }[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.shift()!;
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('sfDirect', () => {
  it('runs a SOQL query with the bearer token and follows nextRecordsUrl like sf data query', async () => {
    const { f, calls } = fakeFetch([
      { status: 200, body: { totalSize: 3, done: false, nextRecordsUrl: '/services/data/v62.0/query/01g-2000', records: [{ Id: 'a' }, { Id: 'b' }] } },
      { status: 200, body: { totalSize: 3, done: true, records: [{ Id: 'c' }] } },
    ]);
    const r = await sfDirect(cfg, ctx, ['data', 'query', '-q', 'SELECT Id FROM Order'], { fetch: f });
    expect(JSON.parse(JSON.stringify(r))).toEqual({ totalSize: 3, done: true, records: [{ Id: 'a' }, { Id: 'b' }, { Id: 'c' }] });
    expect(calls[0].url).toBe('https://org.my.salesforce.com/services/data/v62.0/query?q=SELECT%20Id%20FROM%20Order');
    expect(calls[1].url).toBe('https://org.my.salesforce.com/services/data/v62.0/query/01g-2000');
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer TOKEN');
  });

  it('GETs a REST path and returns the body', async () => {
    const { f, calls } = fakeFetch([{ status: 200, body: { fields: [] } }]);
    expect(await sfDirect(cfg, ctx, ['api', 'request', 'rest', '/services/data/v62.0/sobjects/Order/describe'], { fetch: f })).toEqual({ fields: [] });
    expect(calls[0].init.method).toBe('GET');
  });

  it('POSTs the --body @file contents', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-'));
    const file = path.join(dir, 'b.json');
    await fs.writeFile(file, '{"reportMetadata":{}}');
    const { f, calls } = fakeFetch([{ status: 200, body: { factMap: {} } }]);
    await sfDirect(cfg, ctx, ['api', 'request', 'rest', '/services/data/v62.0/analytics/reports/00O1', '--method', 'POST', '--body', `@${file}`], { fetch: f });
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBe('{"reportMetadata":{}}');
    await fs.rm(dir, { recursive: true });
  });

  it('maps errors like the CLI wrapper', async () => {
    const code = async (status: number, body: unknown) => {
      const { f } = fakeFetch([{ status, body }]);
      return sfDirect(cfg, ctx, ['data', 'query', '-q', 'SELECT Id FROM Order'], { fetch: f }).catch((e: AppError) => e.code);
    };
    expect(await code(401, [{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired' }])).toBe('SESSION_EXPIRED');
    expect(await code(403, [{ errorCode: 'INSUFFICIENT_ACCESS' }])).toBe('NO_ACCESS');
    expect(await code(400, [{ errorCode: 'INVALID_FIELD', message: 'No such column' }])).toBe('SF_UNAVAILABLE');
    expect(await code(400, [{ errorCode: 'INSUFFICIENT_ACCESS_OR_READONLY' }])).toBe('NO_ACCESS');
  });

  it('a network failure is SF_UNAVAILABLE and never carries the token', async () => {
    const f = (async () => { throw new TypeError('fetch failed TOKEN'); }) as unknown as typeof fetch;
    const e = (await sfDirect(cfg, ctx, ['data', 'query', '-q', 'SELECT Id FROM Order'], { fetch: f }).catch((x) => x)) as AppError;
    expect(e.code).toBe('SF_UNAVAILABLE');
    expect(JSON.stringify(e) + e.message).not.toContain('TOKEN');
  });

  it('refuses argument shapes it does not know', () => {
    expect(() => parseArgs(['org', 'list'])).toThrow(AppError);
    expect(() => parseArgs(['api', 'request', 'rest', 'https://evil.example/x'])).toThrow(AppError);
    expect(() => parseArgs(['api', 'request', 'rest', '/services/data/v62.0/x', '--method', 'DELETE'])).toThrow(AppError);
  });
});
