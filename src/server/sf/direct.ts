import fs from 'node:fs/promises';
import type { Config } from '@/server/config';
import { AppError, type UserCtx } from '@/server/types';

// Calls the Salesforce REST API directly with the user's access token, accepting the same two
// argument shapes runSf passes to the sf CLI and returning the same results:
//   ['data', 'query', '-q', soql]                                  -> { records, totalSize, done }
//   ['api', 'request', 'rest', path, ('--method', M)?, ('--body', '@file')?]  -> the response body
// `sf data query` follows nextRecordsUrl up to 50,000 records (org-max-query-limit); so does this.

export type FetchFn = typeof fetch;

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_FETCH = 50_000;
const EXPIRED = /INVALID_SESSION_ID|expired/i;
const NO_ACCESS_CODES = new Set(['INSUFFICIENT_ACCESS', 'INSUFFICIENT_ACCESS_OR_READONLY', 'NOT_FOUND', 'FORBIDDEN']);

function fromErrorCode(code: string | undefined, message: string): AppError {
  if (code === 'INVALID_SESSION_ID' || EXPIRED.test(message)) return new AppError('SESSION_EXPIRED', 'Salesforce session expired');
  if (code && NO_ACCESS_CODES.has(code)) return new AppError('NO_ACCESS', 'No access to this Salesforce resource', { code });
  return new AppError('SF_UNAVAILABLE', 'Salesforce call failed', { code });
}

type Req = { kind: 'query'; soql: string } | { kind: 'rest'; path: string; method: string; bodyFile?: string };

export function parseArgs(args: string[]): Req {
  if (args[0] === 'data' && args[1] === 'query' && args[2] === '-q' && typeof args[3] === 'string' && args.length === 4) {
    return { kind: 'query', soql: args[3] };
  }
  if (args[0] === 'api' && args[1] === 'request' && args[2] === 'rest' && typeof args[3] === 'string' && args[3].startsWith('/services/')) {
    let method = 'GET';
    let bodyFile: string | undefined;
    for (let i = 4; i < args.length; i += 2) {
      const [flag, value] = [args[i], args[i + 1]];
      if (flag === '--method' && /^(GET|POST)$/.test(value ?? '')) method = value!;
      else if (flag === '--body' && value?.startsWith('@')) bodyFile = value.slice(1);
      else throw new AppError('SF_UNAVAILABLE', 'Unsupported Salesforce call');
    }
    return { kind: 'rest', path: args[3], method, bodyFile };
  }
  throw new AppError('SF_UNAVAILABLE', 'Unsupported Salesforce call');
}

async function send(
  ctx: UserCtx, f: FetchFn, path: string, method: string, body: string | undefined, timeoutMs: number,
): Promise<unknown> {
  let res: Response;
  try {
    res = await f(new URL(path, ctx.instanceUrl).toString(), {
      method,
      headers: {
        authorization: `Bearer ${ctx.accessToken}`,
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new AppError('SF_UNAVAILABLE', timedOut ? 'Salesforce timed out' : 'Salesforce unavailable');
  }
  const text = await res.text();
  let parsed: unknown = null;
  if (text !== '') {
    try { parsed = JSON.parse(text); } catch { parsed = text; }
  }
  if (res.status < 400) return parsed;
  if (res.status === 401) throw new AppError('SESSION_EXPIRED', 'Salesforce session expired');
  if (res.status === 403 || res.status === 404) throw new AppError('NO_ACCESS', 'No access to this Salesforce resource', { statusCode: res.status });
  const first = Array.isArray(parsed) && parsed[0] && typeof parsed[0] === 'object' ? (parsed[0] as { errorCode?: string; message?: string }) : {};
  throw fromErrorCode(first.errorCode, String(first.message ?? ''));
}

type Page = { totalSize?: number; done?: boolean; nextRecordsUrl?: string; records?: unknown[] };

export async function sfDirect(
  cfg: Config,
  ctx: UserCtx,
  args: string[],
  opts: { timeoutMs?: number; fetch?: FetchFn } = {},
): Promise<unknown> {
  const f = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const req = parseArgs(args);
  if (req.kind === 'rest') {
    const body = req.bodyFile !== undefined ? await fs.readFile(req.bodyFile, 'utf8') : undefined;
    return send(ctx, f, req.path, req.method, body, timeoutMs);
  }
  const first = (await send(ctx, f, `/services/data/${cfg.sfApiVersion}/query?q=${encodeURIComponent(req.soql)}`, 'GET', undefined, timeoutMs)) as Page;
  const records = [...(first?.records ?? [])];
  let page = first;
  while (page && !page.done && page.nextRecordsUrl && records.length < MAX_FETCH) {
    page = (await send(ctx, f, page.nextRecordsUrl, 'GET', undefined, timeoutMs)) as Page;
    records.push(...(page?.records ?? []));
  }
  const all = records.slice(0, MAX_FETCH);
  return { ...first, records: all, done: true, nextRecordsUrl: undefined, totalSize: first?.totalSize ?? all.length };
}
