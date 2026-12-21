import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '@/server/config';
import { canUseSetupTools, isSuperadmin } from '@/server/auth/admin';
import { getStoredRole, listUsers, recordSignIn, setRole } from './users';

let dir: string;
const mk = (adminUsers: string[] = []) => ({ dataDir: dir, sfHomeRoot: path.join(dir, 'sfhome'), tokenKey: randomBytes(32), adminUsers }) as Config;
const file = () => path.join(dir, 'settings', 'users.json');
const u = (id: string, username = `${id}@x.test`, displayName = id) => ({ userId: id, username, displayName });

beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'users-')); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('users store', () => {
  it('recordSignIn creates a user, then updates lastSeen/name but keeps role and firstSeen', async () => {
    const c = mk();
    await recordSignIn(c, u('005A'), 1000);
    expect(await listUsers(c)).toMatchObject([{ userId: '005A', role: 'user', firstSeen: 1000, lastSeen: 1000 }]);
    await setRole(c, 'actor', '005A', 'superadmin');
    await recordSignIn(c, { userId: '005A', username: 'new@x.test', displayName: 'New' }, 2000);
    expect(await listUsers(c)).toMatchObject([{ userId: '005A', username: 'new@x.test', displayName: 'New', role: 'superadmin', firstSeen: 1000, lastSeen: 2000 }]);
  });

  it('writes mode 600 and sorts by lastSeen desc', async () => {
    const c = mk();
    await recordSignIn(c, u('005A'), 1000);
    await recordSignIn(c, u('005B'), 3000);
    await recordSignIn(c, u('005C'), 2000);
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
    expect((await listUsers(c)).map((x) => x.userId)).toEqual(['005B', '005C', '005A']);
  });

  it('moves a corrupt file aside and lists nothing', async () => {
    const c = mk();
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(file(), '{not json');
    expect(await listUsers(c)).toEqual([]);
    const names = await fs.readdir(path.dirname(file()));
    expect(names.some((n) => n.startsWith('users.json.corrupt-'))).toBe(true);
    expect(names).not.toContain('users.json');
  });

  it('setRole makes a superadmin; unknown user is NOT_FOUND; ADMIN_USERS user is LOCKED', async () => {
    const c = mk(['boss@x.test']);
    await recordSignIn(c, u('005A'), 1);
    await recordSignIn(c, u('005B', 'boss@x.test'), 2);
    expect(await isSuperadmin(c, u('005A'))).toBe(false);
    await setRole(c, 'actor', '005A', 'superadmin');
    expect(await isSuperadmin(c, u('005A'))).toBe(true);
    await expect(setRole(c, 'actor', '005Z', 'user')).rejects.toThrow('NOT_FOUND');
    await expect(setRole(c, 'actor', '005B', 'user')).rejects.toThrow('LOCKED');
    const a = (await listUsers(c)).find((x) => x.userId === '005A')!;
    expect(a).toMatchObject({ roleUpdatedBy: 'actor' });
    expect(typeof a.roleUpdatedAt).toBe('number');
  });

  it('refuses demoting the last superadmin, allows it with two', async () => {
    const c = mk();
    await recordSignIn(c, u('005A'), 1);
    await recordSignIn(c, u('005B'), 2);
    await setRole(c, 'actor', '005A', 'superadmin');
    await expect(setRole(c, 'actor', '005A', 'user')).rejects.toThrow('LAST_SUPERADMIN');
    await setRole(c, 'actor', '005B', 'superadmin');
    await setRole(c, 'actor', '005A', 'user');
    expect(await isSuperadmin(c, u('005A'))).toBe(false);
  });

  it('an ADMIN_USERS user in the file counts toward the last-superadmin rule', async () => {
    const c = mk(['boss@x.test']);
    await recordSignIn(c, u('005A'), 1);
    await recordSignIn(c, u('005B', 'boss@x.test'), 2);
    await setRole(c, 'actor', '005A', 'superadmin');
    await expect(setRole(c, 'actor', '005A', 'user')).resolves.toBeUndefined();
    expect((await listUsers(c)).find((r) => r.userId === '005A')?.effectiveRole).toBe('user');
  });

  it('listUsers marks lockedBySetting and effectiveRole for ADMIN_USERS users', async () => {
    const c = mk(['boss@x.test']);
    await recordSignIn(c, u('005B', 'Boss@X.test'), 2);
    expect(await listUsers(c)).toMatchObject([{ role: 'user', lockedBySetting: true, effectiveRole: 'superadmin' }]);
  });

  it('keeps a technical role across sign-ins and reports it', async () => {
    const c = mk();
    await recordSignIn(c, u('005A'), 1);
    await setRole(c, 'actor', '005A', 'technical');
    await recordSignIn(c, u('005A'), 2);
    expect(await getStoredRole(c, '005A')).toBe('technical');
    expect(await isSuperadmin(c, u('005A'))).toBe(false);
    expect((await listUsers(c))[0]).toMatchObject({ role: 'technical', effectiveRole: 'technical' });
  });

  it('getStoredRole maps an unknown stored role to user', async () => {
    const c = mk();
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(file(), JSON.stringify({ version: 1, users: { '005A': { userId: '005A', username: '', displayName: 'A', role: 'owner', firstSeen: 1, lastSeen: 1 } } }));
    expect(await getStoredRole(c, '005A')).toBe('user');
    expect(await getStoredRole(c, '005Z')).toBe('user');
  });

  it('demoting the last superadmin to technical is refused', async () => {
    const c = mk();
    await recordSignIn(c, u('005A'), 1);
    await setRole(c, 'actor', '005A', 'superadmin');
    await expect(setRole(c, 'actor', '005A', 'technical')).rejects.toThrow('LAST_SUPERADMIN');
  });

  it('listUsers effectiveRole is superadmin when locked by ADMIN_USERS even if stored technical', async () => {
    const c = mk(['boss@x.test']);
    await recordSignIn(c, u('005B', 'boss@x.test'), 2);
    await fs.writeFile(file(), JSON.stringify({ version: 1, users: { '005B': { userId: '005B', username: 'boss@x.test', displayName: 'B', role: 'technical', firstSeen: 1, lastSeen: 2 } } }));
    expect((await listUsers(c))[0]).toMatchObject({ lockedBySetting: true, effectiveRole: 'superadmin' });
  });

  it('canUseSetupTools: superadmin, technical, ADMIN_USERS yes; user no', async () => {
    const c = mk(['boss@x.test']);
    for (const id of ['005A', '005B', '005C']) await recordSignIn(c, u(id), 1);
    await setRole(c, 'actor', '005A', 'superadmin');
    await setRole(c, 'actor', '005B', 'technical');
    expect(await canUseSetupTools(c, u('005A'))).toBe(true);
    expect(await canUseSetupTools(c, u('005B'))).toBe(true);
    expect(await canUseSetupTools(c, u('005C'))).toBe(false);
    expect(await canUseSetupTools(c, u('005D', 'boss@x.test'))).toBe(true);
  });

  it('concurrent sign-ins do not lose each other', async () => {
    const c = mk();
    await Promise.all(['005A', '005B', '005C', '005D'].map((id) => recordSignIn(c, u(id), 5)));
    expect(await listUsers(c)).toHaveLength(4);
  });
});
