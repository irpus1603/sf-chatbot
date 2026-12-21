import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isAdmin, isSuperadmin, requireAdmin } from '@/server/auth/admin';
import { saveTokens, type StoredTokens } from '@/server/auth/tokenStore';
import { createSessionCookie } from '@/server/auth/session';
import { recordSignIn, setRole } from '@/server/auth/users';
import type { Config } from '@/server/config';

const ID18 = '005000000000001AAA';
const cfgWith = (adminUsers: string[]) => ({ adminUsers }) as Config;

describe('isAdmin', () => {
  it('matches a username in any case', () => {
    expect(isAdmin(cfgWith(['admin@example.com']), { userId: ID18, username: 'Admin@Example.COM' })).toBe(true);
  });
  it('matches an exact 18-char id', () => {
    expect(isAdmin(cfgWith([ID18]), { userId: ID18 })).toBe(true);
  });
  it('matches a listed 15-char id against the first 15 chars', () => {
    expect(isAdmin(cfgWith([ID18.slice(0, 15)]), { userId: ID18 })).toBe(true);
  });
  it('is case-sensitive for ids', () => {
    expect(isAdmin(cfgWith([ID18.toLowerCase()]), { userId: ID18 })).toBe(false);
  });
  it('is false for an empty list', () => {
    expect(isAdmin(cfgWith([]), { userId: ID18, username: 'a@b.c' })).toBe(false);
  });
  it('is false with no username and an unlisted id', () => {
    expect(isAdmin(cfgWith(['a@b.c', '005000000000002']), { userId: ID18 })).toBe(false);
  });
});

describe('requireAdmin', () => {
  it('returns 401 signed out, 403 non-admin, tokens for an admin', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-admin-'));
    try {
      const cfg = { adminUsers: ['boss@example.com'], dataDir: dir, sessionSecret: 's'.repeat(40), tokenKey: crypto.randomBytes(32) } as Config;
      expect(await requireAdmin(cfg, undefined)).toEqual({ status: 401 });
      const t: StoredTokens = { userId: ID18, instanceUrl: 'https://i.example', accessToken: 'at', refreshToken: 'rt', displayName: 'X', issuedAt: Date.now() };
      await saveTokens(cfg, t);
      const cookie = createSessionCookie(cfg, ID18);
      expect(await requireAdmin(cfg, cookie)).toEqual({ status: 403 });
      await saveTokens(cfg, { ...t, username: 'Boss@Example.com' });
      const r = await requireAdmin(cfg, cookie);
      expect('tokens' in r && r.tokens.userId).toBe(ID18);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('isSuperadmin / requireAdmin with users.json', () => {
  it('a file superadmin passes requireAdmin without ADMIN_USERS; a plain user gets 403', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-super-'));
    try {
      const cfg = { adminUsers: [] as string[], dataDir: dir, sessionSecret: 's'.repeat(40), tokenKey: crypto.randomBytes(32) } as Config;
      const t: StoredTokens = { userId: ID18, instanceUrl: 'https://i.example', accessToken: 'at', refreshToken: 'rt', displayName: 'X', username: 'x@y.z', issuedAt: Date.now() };
      await saveTokens(cfg, t);
      await recordSignIn(cfg, t);
      const cookie = createSessionCookie(cfg, ID18);
      expect(await isSuperadmin(cfg, t)).toBe(false);
      expect(await requireAdmin(cfg, cookie)).toEqual({ status: 403 });
      await setRole(cfg, 'actor', ID18, 'superadmin');
      expect(await isSuperadmin(cfg, t)).toBe(true);
      const r = await requireAdmin(cfg, cookie);
      expect('tokens' in r && r.tokens.userId).toBe(ID18);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('ADMIN_USERS match is superadmin even with no users.json', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-super-'));
    try {
      const cfg = { adminUsers: ['a@b.c'], dataDir: dir, sfHomeRoot: path.join(dir, 'sfhome') } as Config;
      expect(await isSuperadmin(cfg, { userId: ID18, username: 'A@B.C' })).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
