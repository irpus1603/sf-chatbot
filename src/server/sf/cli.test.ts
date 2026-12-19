import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '@/server/config';
import { AppError, type UserCtx } from '@/server/types';
import type { StoredTokens } from '@/server/auth/tokenStore';

vi.mock('@/server/auth/oauth', () => ({ refreshTokens: vi.fn() }));
vi.mock('@/server/auth/tokenStore', () => ({ saveTokens: vi.fn() }));

import { refreshTokens } from '@/server/auth/oauth';
import { saveTokens } from '@/server/auth/tokenStore';
import { runSf, withRefresh, type ExecFn } from './cli';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
let cfg: Config;
let n = 0;
const ctxFor = (userId: string, accessToken = 'tok-1'): UserCtx => ({
  userId, instanceUrl: 'https://example.my.salesforce.com', accessToken,
});

type Call = { file: string; args: string[]; env: NodeJS.ProcessEnv };
function fakeExec(handler?: (c: Call) => Promise<{ stdout: string; stderr: string }> | { stdout: string; stderr: string }) {
  const calls: Call[] = [];
  const exec: ExecFn = async (file, args, opts) => {
    const c = { file, args, env: opts.env };
    calls.push(c);
    return handler ? handler(c) : { stdout: JSON.stringify({ status: 0, result: { ok: true } }), stderr: '' };
  };
  return { exec, calls };
}

beforeEach(async () => {
  vi.clearAllMocks();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cb-sf-'));
  cfg = { sfBin: 'sf', dataDir, sfApiVersion: 'v62.0' } as Config;
  n++;
});

describe('runSf', () => {
  it('uses sfBin, keeps the token out of argv, isolates HOME', async () => {
    const { exec, calls } = fakeExec();
    const ctx = ctxFor(`user-${n}`, 'secret-token-xyz');
    const r = await runSf(cfg, ctx, ['org', 'display'], { exec });
    expect(r).toEqual({ ok: true });
    for (const c of calls) {
      expect(c.file).toBe('sf');
      expect(c.args).not.toContain('secret-token-xyz');
      expect(c.env.HOME!.endsWith(sha(ctx.userId))).toBe(true);
      expect(c.env.SF_USE_GENERIC_UNIX_KEYCHAIN).toBe('true');
      expect(c.env.SF_AUTOUPDATE_DISABLE).toBe('true');
      expect(c.env.SF_SKIP_NEW_VERSION_CHECK).toBe('true');
      expect(c.env.SF_DISABLE_TELEMETRY).toBe('true');
    }
    expect(calls[0].env.SF_ACCESS_TOKEN).toBe('secret-token-xyz');
    expect(calls[0].args).toEqual(['org', 'login', 'access-token', '-r', ctx.instanceUrl, '-a', 'cb', '-p', '--json']);
    expect(calls[1].args).toEqual(['org', 'display', '-o', 'cb', '--json']);
    const stored = await fs.readFile(path.join(calls[0].env.HOME!, '.cb-token-hash'), 'utf8');
    expect(stored).toBe(sha('secret-token-xyz'));
  });

  it('logs in once per token, again when the token changes', async () => {
    const { exec, calls } = fakeExec();
    const u = `user-${n}`;
    await runSf(cfg, ctxFor(u, 'a'), ['org', 'display'], { exec });
    await runSf(cfg, ctxFor(u, 'a'), ['org', 'display'], { exec });
    expect(calls.filter((c) => c.args[1] === 'login')).toHaveLength(1);
    await runSf(cfg, ctxFor(u, 'b'), ['org', 'display'], { exec });
    expect(calls.filter((c) => c.args[1] === 'login')).toHaveLength(2);
  });

  it('raw mode skips --json and returns the parsed body', async () => {
    const { exec, calls } = fakeExec((c) =>
      c.args[1] === 'login' ? { stdout: '{"status":0,"result":{}}', stderr: '' } : { stdout: '{"reports":[1]}', stderr: '' });
    const r = await runSf(cfg, ctxFor(`user-${n}`), ['api', 'request', 'rest', '/x'], { exec, raw: true });
    expect(r).toEqual({ reports: [1] });
    expect(calls[1].args).toEqual(['api', 'request', 'rest', '/x', '-o', 'cb']);
  });

  it.each([
    [{ status: 1, name: 'INVALID_SESSION_ID', message: 'x' }, 'SESSION_EXPIRED'],
    [{ status: 401, message: 'x' }, 'SESSION_EXPIRED'],
  ])('maps json error %j to %s', async (body, code) => {
    const { exec } = fakeExec((c) =>
      c.args[1] === 'login' ? { stdout: '{"status":0,"result":{}}', stderr: '' } : { stdout: JSON.stringify(body), stderr: '' });
    await expect(runSf(cfg, ctxFor(`user-${n}`), ['org', 'display'], { exec })).rejects.toMatchObject({ code });
  });

  it('maps a non-zero exit that still printed json on stdout', async () => {
    const { exec } = fakeExec((c) => {
      if (c.args[1] === 'login') return { stdout: '{"status":0,"result":{}}', stderr: '' };
      throw Object.assign(new Error('exit 1'), { code: 1, stdout: '{"status":1,"name":"INVALID_SESSION_ID"}', stderr: '' });
    });
    await expect(runSf(cfg, ctxFor(`user-${n}`), ['org', 'display'], { exec })).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });

  it.each([
    ['INVALID_SESSION_ID', 'SESSION_EXPIRED'],
    ['INSUFFICIENT_ACCESS', 'NO_ACCESS'],
    ['NOT_FOUND', 'NO_ACCESS'],
  ])('maps raw body errorCode %s to %s', async (errorCode, code) => {
    const { exec } = fakeExec((c) =>
      c.args[1] === 'login' ? { stdout: '{"status":0,"result":{}}', stderr: '' } : { stdout: JSON.stringify([{ errorCode, message: 'm' }]), stderr: '' });
    await expect(runSf(cfg, ctxFor(`user-${n}`), ['api', 'request', 'rest', '/x'], { exec, raw: true }))
      .rejects.toMatchObject({ code });
  });

  it('maps ENOENT and timeout to SF_UNAVAILABLE', async () => {
    const enoent = fakeExec(() => { throw Object.assign(new Error('spawn sf ENOENT'), { code: 'ENOENT' }); });
    await expect(runSf(cfg, ctxFor(`user-${n}`), ['org', 'display'], { exec: enoent.exec })).rejects.toMatchObject({ code: 'SF_UNAVAILABLE' });
    const to = fakeExec(() => { throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM', code: null }); });
    await expect(runSf(cfg, ctxFor(`user-${n}b`), ['org', 'display'], { exec: to.exec })).rejects.toMatchObject({ code: 'SF_UNAVAILABLE' });
  });

  it('a failed login is not remembered', async () => {
    let fail = true;
    const { exec, calls } = fakeExec((c) => {
      if (c.args[1] === 'login' && fail) return { stdout: '{"status":1,"name":"INVALID_SESSION_ID"}', stderr: '' };
      return { stdout: '{"status":0,"result":{}}', stderr: '' };
    });
    const u = ctxFor(`user-${n}`);
    await expect(runSf(cfg, u, ['org', 'display'], { exec })).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    fail = false;
    await runSf(cfg, u, ['org', 'display'], { exec });
    expect(calls.filter((c) => c.args[1] === 'login')).toHaveLength(2);
  });

  it('never overlaps calls for the same user but allows different users in parallel', async () => {
    const spans: { user: string; start: number; end: number }[] = [];
    const mk = (user: string) => fakeExec(async (c) => {
      const start = Date.now();
      await new Promise((r) => setTimeout(r, 30));
      if (c.args[1] !== 'login') spans.push({ user, start, end: Date.now() });
      return { stdout: '{"status":0,"result":{}}', stderr: '' };
    });
    const a = mk('A'), b = mk('B');
    const ua = ctxFor(`user-${n}-A`), ub = ctxFor(`user-${n}-B`);
    await Promise.all([
      runSf(cfg, ua, ['x'], { exec: a.exec }), runSf(cfg, ua, ['y'], { exec: a.exec }), runSf(cfg, ua, ['z'], { exec: a.exec }),
      runSf(cfg, ub, ['x'], { exec: b.exec }),
    ]);
    const as = spans.filter((s) => s.user === 'A').sort((x, y) => x.start - y.start);
    expect(as).toHaveLength(3);
    for (let i = 1; i < as.length; i++) expect(as[i].start).toBeGreaterThanOrEqual(as[i - 1].end);
    const bs = spans.find((s) => s.user === 'B')!;
    expect(as.some((s) => bs.start < s.end && s.start < bs.end)).toBe(true);
  });

  it('keeps the queue alive after a failure', async () => {
    const u = ctxFor(`user-${n}`);
    const bad = fakeExec(() => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); });
    const good = fakeExec();
    const p1 = runSf(cfg, u, ['a'], { exec: bad.exec });
    const p2 = runSf(cfg, u, ['b'], { exec: good.exec });
    await expect(p1).rejects.toBeInstanceOf(AppError);
    await expect(p2).resolves.toEqual({ ok: true });
  });
});

describe('withRefresh', () => {
  const tokens: StoredTokens = {
    userId: 'u', instanceUrl: 'https://example.my.salesforce.com', accessToken: 'old',
    refreshToken: 'r', displayName: 'U', issuedAt: 1,
  };

  it('refreshes once on SESSION_EXPIRED, saves, and retries', async () => {
    const fresh = { ...tokens, accessToken: 'new' };
    vi.mocked(refreshTokens).mockResolvedValue(fresh);
    const seen: string[] = [];
    const fn = vi.fn(async (ctx: UserCtx) => {
      seen.push(ctx.accessToken);
      if (seen.length === 1) throw new AppError('SESSION_EXPIRED', 'x');
      return 'done';
    });
    await expect(withRefresh(cfg, tokens, fn)).resolves.toBe('done');
    expect(seen).toEqual(['old', 'new']);
    expect(saveTokens).toHaveBeenCalledTimes(1);
    expect(saveTokens).toHaveBeenCalledWith(cfg, fresh);
  });

  it('throws SESSION_EXPIRED when the retry also fails', async () => {
    vi.mocked(refreshTokens).mockResolvedValue({ ...tokens, accessToken: 'new' });
    const fn = vi.fn(async () => { throw new AppError('SESSION_EXPIRED', 'x'); });
    await expect(withRefresh(cfg, tokens, fn)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(refreshTokens).toHaveBeenCalledTimes(1);
  });

  it('does not refresh on other errors, and propagates a failed refresh', async () => {
    await expect(withRefresh(cfg, tokens, async () => { throw new AppError('NO_ACCESS', 'x'); }))
      .rejects.toMatchObject({ code: 'NO_ACCESS' });
    expect(refreshTokens).not.toHaveBeenCalled();
    vi.mocked(refreshTokens).mockRejectedValue(new AppError('SESSION_EXPIRED', 'revoked'));
    await expect(withRefresh(cfg, tokens, async () => { throw new AppError('SESSION_EXPIRED', 'x'); }))
      .rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(saveTokens).not.toHaveBeenCalled();
  });
});
