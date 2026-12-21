import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { seal, open } from '@/server/crypto';
import { saveTokens, getTokens, deleteTokens } from '@/server/auth/tokenStore';
import { createSessionCookie, readSessionCookie } from '@/server/auth/session';
import type { Config } from '@/server/config';

const H4 = 4 * 60 * 60 * 1000;
let dir: string;
let cfg: Config;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-auth-'));
  cfg = {
    dataDir: dir,
    sfHomeRoot: path.join(dir, 'sfhome'),
    sessionSecret: 's'.repeat(40),
    tokenKey: crypto.randomBytes(32),
  } as Config;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('crypto', () => {
  it('round-trips, rejects wrong key and tampering', () => {
    const k = crypto.randomBytes(32);
    const s = seal('hello', k);
    expect(open(s, k)).toBe('hello');
    expect(() => open(s, crypto.randomBytes(32))).toThrow();
    const buf = Buffer.from(s, 'base64');
    buf[buf.length - 1] ^= 1;
    expect(() => open(buf.toString('base64'), k)).toThrow();
  });
});

describe('tokenStore', () => {
  const t = { userId: 'u@x.com', instanceUrl: 'https://i', accessToken: 'AT', refreshToken: 'RT-secret-123', displayName: 'U', issuedAt: 1 };
  it('round-trips encrypted with mode 0600', async () => {
    await saveTokens(cfg, t);
    expect(await getTokens(cfg, t.userId)).toEqual(t);
    const f = path.join(dir, 'tokens', crypto.createHash('sha256').update(t.userId).digest('hex') + '.json');
    expect(fs.readFileSync(f, 'utf8')).not.toContain('RT-secret-123');
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
  });
  it('handles concurrent saves for the same user', async () => {
    const a = { ...t, accessToken: 'A' };
    const b = { ...t, accessToken: 'B' };
    await Promise.all([saveTokens(cfg, a), saveTokens(cfg, b)]);
    const got = await getTokens(cfg, t.userId);
    expect([a, b]).toContainEqual(got);
    expect(fs.readdirSync(path.join(dir, 'tokens')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
  it('returns null for unknown user and deletes', async () => {
    expect(await getTokens(cfg, 'nobody')).toBeNull();
    await saveTokens(cfg, t);
    await deleteTokens(cfg, t.userId);
    expect(await getTokens(cfg, t.userId)).toBeNull();
  });
  it('deleteTokens also removes the user\'s sf home (the CLI\'s copy of the access token)', async () => {
    const home = path.join(dir, 'sfhome', crypto.createHash('sha256').update(t.userId).digest('hex'));
    const other = path.join(dir, 'sfhome', 'other-user');
    fs.mkdirSync(path.join(home, '.sfdx'), { recursive: true });
    fs.writeFileSync(path.join(home, '.sfdx', 'key.json'), '{}');
    fs.mkdirSync(other, { recursive: true });
    await saveTokens(cfg, t);
    await deleteTokens(cfg, t.userId);
    expect(fs.existsSync(home)).toBe(false);
    expect(fs.existsSync(other)).toBe(true);
    await expect(deleteTokens(cfg, 'never-signed-in')).resolves.toBeUndefined();
  });
  it('a corrupt token file or a rotated key reads as signed out and the file is removed', async () => {
    const f = path.join(dir, 'tokens', crypto.createHash('sha256').update(t.userId).digest('hex') + '.json');
    await saveTokens(cfg, t);
    const rotated = { ...cfg, tokenKey: crypto.randomBytes(32) } as Config;
    expect(await getTokens(rotated, t.userId)).toBeNull();
    expect(fs.existsSync(f)).toBe(false);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, 'not json');
    expect(await getTokens(cfg, t.userId)).toBeNull();
    expect(fs.existsSync(f)).toBe(false);
  });
});

describe('session cookie', () => {
  it('expires after 4h and rejects tampering', () => {
    const now = 1_000_000;
    const c = createSessionCookie(cfg, 'u1', now);
    expect(readSessionCookie(cfg, c, now + H4 - 1)).toEqual({ userId: 'u1' });
    expect(readSessionCookie(cfg, c, now + H4 + 1)).toBeNull();
    const [p, sig] = c.split('.');
    const bad = Buffer.from(JSON.stringify({ userId: 'u2', exp: now + H4 })).toString('base64url');
    expect(readSessionCookie(cfg, `${bad}.${sig}`, now)).toBeNull();
    expect(readSessionCookie(cfg, `${p}.x`, now)).toBeNull();
    expect(readSessionCookie(cfg, undefined, now)).toBeNull();
  });
});
