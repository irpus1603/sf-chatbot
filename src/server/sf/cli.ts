import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Config } from '@/server/config';
import { refreshTokens } from '@/server/auth/oauth';
import { saveTokens, type StoredTokens } from '@/server/auth/tokenStore';
import { AppError, type UserCtx } from '@/server/types';

export type ExecFn = (
  file: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number },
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
  const home = path.join(cfg.dataDir, 'sfhome', sha256(userId));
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

function fromErrorCode(code: string | undefined, message: string): AppError {
  if (code === 'INVALID_SESSION_ID') return new AppError('SESSION_EXPIRED', 'Salesforce session expired');
  if (code === 'INSUFFICIENT_ACCESS' || code === 'INSUFFICIENT_ACCESS_OR_READONLY' || code === 'NOT_FOUND') {
    return new AppError('NO_ACCESS', 'No access to this Salesforce resource', { code, message });
  }
  return new AppError('SF_UNAVAILABLE', 'Salesforce CLI call failed', { code, message });
}

// Throws an AppError when the parsed sf output is an error envelope / Salesforce error body.
function throwIfError(parsed: unknown, raw: boolean): void {
  if (raw) {
    if (Array.isArray(parsed) && parsed.length > 0 && parsed[0] && typeof parsed[0] === 'object' && 'errorCode' in parsed[0]) {
      const e = parsed[0] as { errorCode?: string; message?: string };
      throw fromErrorCode(e.errorCode, String(e.message ?? ''));
    }
    return;
  }
  if (parsed && typeof parsed === 'object' && 'status' in parsed) {
    const p = parsed as { status?: number; name?: string; message?: string };
    if (p.status === 0) return;
    if (p.status === 401) throw new AppError('SESSION_EXPIRED', 'Salesforce session expired');
    throw fromErrorCode(p.name, String(p.message ?? ''));
  }
}

function tryParse(s: unknown): unknown | undefined {
  if (typeof s !== 'string' || s.trim() === '') return undefined;
  try { return JSON.parse(s); } catch { return undefined; }
}

async function execSf(
  cfg: Config, exec: ExecFn, args: string[], env: NodeJS.ProcessEnv, timeout: number, raw: boolean,
): Promise<unknown> {
  let stdout: string;
  try {
    ({ stdout } = await exec(cfg.sfBin, args, { env, timeout, maxBuffer: MAX_BUFFER }));
  } catch (e) {
    // sf --json prints its JSON error on stdout even on a non-zero exit.
    const err = e as { stdout?: string; code?: unknown; killed?: boolean; signal?: string | null };
    const parsed = tryParse(err.stdout);
    if (parsed !== undefined) {
      throwIfError(parsed, raw);
    }
    const timedOut = err.killed === true || !!err.signal;
    throw new AppError('SF_UNAVAILABLE', timedOut ? 'Salesforce CLI timed out' : 'Salesforce CLI unavailable', { code: err.code });
  }
  const parsed = tryParse(stdout);
  if (parsed === undefined) throw new AppError('SF_UNAVAILABLE', 'Salesforce CLI returned unreadable output');
  throwIfError(parsed, raw);
  return parsed;
}

async function ensureLogin(
  cfg: Config, ctx: UserCtx, home: string, exec: ExecFn, timeout: number,
): Promise<void> {
  const want = sha256(ctx.accessToken);
  const hashFile = path.join(home, HASH_FILE);
  const have = await fs.readFile(hashFile, 'utf8').catch(() => '');
  if (have === want) return;
  const args = ['org', 'login', 'access-token', '-r', ctx.instanceUrl, '-a', ALIAS, '-p', '--json'];
  await execSf(cfg, exec, args, buildEnv(home, { SF_ACCESS_TOKEN: ctx.accessToken }), timeout, false);
  await fs.writeFile(hashFile, want, { mode: 0o600 });
}

export async function runSf(
  cfg: Config,
  ctx: UserCtx,
  args: string[],
  opts: { timeoutMs?: number; exec?: ExecFn; raw?: boolean } = {},
): Promise<unknown> {
  const exec = opts.exec ?? defaultExec;
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const raw = opts.raw === true;
  return enqueue(ctx.userId, async () => {
    const home = await userHome(cfg, ctx.userId);
    await ensureLogin(cfg, ctx, home, exec, timeout);
    const full = [...args, '-o', ALIAS, ...(raw ? [] : ['--json'])];
    const parsed = await execSf(cfg, exec, full, buildEnv(home), timeout, raw);
    return raw ? parsed : (parsed as { result?: unknown }).result;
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
