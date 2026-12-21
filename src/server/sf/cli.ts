import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Config } from '@/server/config';
import { refreshTokens } from '@/server/auth/oauth';
import { saveTokens, type StoredTokens } from '@/server/auth/tokenStore';
import { AppError, type UserCtx } from '@/server/types';
import { sfDirect } from './direct';
import { sfHomeDir } from './home';

export type ExecFn = (
  file: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; cwd: string },
) => Promise<{ stdout: string; stderr: string }>;

const execFileP = promisify(execFile);
const defaultExec: ExecFn = (file, args, opts) => execFileP(file, args, opts);

const MAX_BUFFER = 20 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const ALIAS = 'cb';
const HASH_FILE = '.cb-token-hash';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// Per-process, per-user queue: calls for one user run strictly one at a time.
const queues = new Map<string, Promise<unknown>>();
function enqueue<T>(userId: string, job: () => Promise<T>): Promise<T> {
  const prev = queues.get(userId) ?? Promise.resolve();
  const run = prev.then(job, job);
  const tail = run.catch(() => undefined);
  queues.set(userId, tail);
  void tail.then(() => { if (queues.get(userId) === tail) queues.delete(userId); });
  return run;
}

export async function userHome(cfg: Config, userId: string): Promise<string> {
  const home = sfHomeDir(cfg, userId);
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.chmod(home, 0o700);
  return home;
}

function buildEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    HOME: home,
    SF_USE_GENERIC_UNIX_KEYCHAIN: 'true',
    SF_AUTOUPDATE_DISABLE: 'true',
    SF_SKIP_NEW_VERSION_CHECK: 'true',
    SF_DISABLE_TELEMETRY: 'true',
    ...extra,
  };
  return env as NodeJS.ProcessEnv;
}

const EXPIRED = /INVALID_SESSION_ID|expired/i;
const NO_ACCESS_CODES = new Set(['INSUFFICIENT_ACCESS', 'INSUFFICIENT_ACCESS_OR_READONLY', 'NOT_FOUND', 'FORBIDDEN']);

function fromErrorCode(code: string | undefined, message: string): AppError {
  if (code === 'INVALID_SESSION_ID' || EXPIRED.test(message)) return new AppError('SESSION_EXPIRED', 'Salesforce session expired');
  if (code && NO_ACCESS_CODES.has(code)) return new AppError('NO_ACCESS', 'No access to this Salesforce resource', { code });
  return new AppError('SF_UNAVAILABLE', 'Salesforce CLI call failed', { code });
}

type RestResult = { statusCode: number; body: unknown };
const isRestResult = (v: unknown): v is RestResult =>
  !!v && typeof v === 'object' && typeof (v as { statusCode?: unknown }).statusCode === 'number';

// `sf api request rest --json` prints { status, result: { statusCode, headers, body } } for any HTTP
// response (status 1 and exit 1 when statusCode >= 400); body is the parsed JSON response.
function restBody(r: RestResult): unknown {
  const { statusCode, body } = r;
  if (statusCode < 400) return body;
  if (statusCode === 401) throw new AppError('SESSION_EXPIRED', 'Salesforce session expired');
  if (statusCode === 403 || statusCode === 404) throw new AppError('NO_ACCESS', 'No access to this Salesforce resource', { statusCode });
  const first = Array.isArray(body) && body[0] && typeof body[0] === 'object' ? (body[0] as { errorCode?: string; message?: string }) : {};
  throw fromErrorCode(first.errorCode, String(first.message ?? ''));
}

// Returns the command result, or throws an AppError for an sf error envelope / HTTP error.
function unwrap(parsed: unknown, rest: boolean): unknown {
  const p = (parsed && typeof parsed === 'object' ? parsed : {}) as { status?: number; name?: string; message?: string; result?: unknown };
  if (rest && isRestResult(p.result)) return restBody(p.result);
  if (p.status === 0) return p.result;
  if (p.status === 401) throw new AppError('SESSION_EXPIRED', 'Salesforce session expired');
  throw fromErrorCode(p.name, String(p.message ?? ''));
}

function tryParse(s: unknown): unknown | undefined {
  if (typeof s !== 'string' || s.trim() === '') return undefined;
  try { return JSON.parse(s); } catch { return undefined; }
}

async function execSf(
  cfg: Config, exec: ExecFn, args: string[], env: NodeJS.ProcessEnv, cwd: string, timeout: number, rest: boolean,
): Promise<unknown> {
  let stdout: string;
  try {
    ({ stdout } = await exec(cfg.sfBin, args, { env, cwd, timeout, maxBuffer: MAX_BUFFER }));
  } catch (e) {
    // sf --json prints its JSON (error envelope or HTTP result) on stdout even on a non-zero exit.
    const err = e as { stdout?: string; stderr?: string; code?: unknown; killed?: boolean; signal?: string | null };
    const parsed = tryParse(err.stdout);
    if (parsed !== undefined) return unwrap(parsed, rest);
    // Some failures (e.g. an expired access token during sf's own auth check) only reach stderr.
    // stderr is matched, never logged or kept.
    if (typeof err.stderr === 'string' && EXPIRED.test(err.stderr)) throw new AppError('SESSION_EXPIRED', 'Salesforce session expired');
    const timedOut = err.killed === true || !!err.signal;
    throw new AppError('SF_UNAVAILABLE', timedOut ? 'Salesforce CLI timed out' : 'Salesforce CLI unavailable', { code: err.code });
  }
  const parsed = tryParse(stdout);
  if (parsed === undefined) throw new AppError('SF_UNAVAILABLE', 'Salesforce CLI returned unreadable output');
  return unwrap(parsed, rest);
}

async function ensureLogin(
  cfg: Config, ctx: UserCtx, home: string, exec: ExecFn, timeout: number,
): Promise<void> {
  const want = sha256(ctx.accessToken);
  const hashFile = path.join(home, HASH_FILE);
  const have = await fs.readFile(hashFile, 'utf8').catch(() => '');
  if (have === want) return;
  const args = ['org', 'login', 'access-token', '-r', ctx.instanceUrl, '-a', ALIAS, '-p', '--json'];
  await execSf(cfg, exec, args, buildEnv(home, { SF_ACCESS_TOKEN: ctx.accessToken }), home, timeout, false);
  await fs.writeFile(hashFile, want, { mode: 0o600 });
}

export async function runSf(
  cfg: Config,
  ctx: UserCtx,
  args: string[],
  opts: { timeoutMs?: number; exec?: ExecFn; raw?: boolean } = {},
): Promise<unknown> {
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // Direct REST gives the same results (checked side by side) without a CLI start-up per call.
  if (!opts.exec && cfg.sfTransport !== 'cli') return sfDirect(cfg, ctx, args, { timeoutMs: timeout });
  const exec = opts.exec ?? defaultExec;
  // raw: an `api request rest` call; the result is the HTTP response body.
  const rest = opts.raw === true;
  return enqueue(ctx.userId, async () => {
    const home = await userHome(cfg, ctx.userId);
    await ensureLogin(cfg, ctx, home, exec, timeout);
    return execSf(cfg, exec, [...args, '-o', ALIAS, '--json'], buildEnv(home), home, timeout, rest);
  });
}

export async function withRefresh<T>(
  cfg: Config, tokens: StoredTokens, fn: (ctx: UserCtx) => Promise<T>,
): Promise<T> {
  const ctxOf = (t: StoredTokens): UserCtx => ({ userId: t.userId, instanceUrl: t.instanceUrl, accessToken: t.accessToken });
  try {
    return await fn(ctxOf(tokens));
  } catch (e) {
    if (!(e instanceof AppError) || e.code !== 'SESSION_EXPIRED') throw e;
  }
  const fresh = await refreshTokens(cfg, tokens);
  await saveTokens(cfg, fresh);
  return fn(ctxOf(fresh));
}
