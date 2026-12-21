import path from 'node:path';
import type { Config } from '@/server/config';
import type { StoredTokens } from '@/server/auth/tokenStore';
import { isAdmin } from '@/server/auth/admin';
import { readJson, updateJson, type JsonStoreOpts } from '@/server/store/jsonFile';

export type Role = 'superadmin' | 'technical' | 'user';
const toRole = (r: unknown): Role => (r === 'superadmin' || r === 'technical' ? r : 'user');
export type UserRecord = {
  userId: string; username: string; displayName: string; role: Role;
  firstSeen: number; lastSeen: number; roleUpdatedAt?: number; roleUpdatedBy?: string;
};
type StoredFile = { version: 1; users: Record<string, UserRecord> };

const fileFor = (cfg: Config) => path.join(cfg.dataDir, 'settings', 'users.json');
const store: JsonStoreOpts<StoredFile> = {
  event: 'users',
  empty: () => ({ version: 1, users: {} }),
  parse: (json) => {
    const j = json as Partial<StoredFile> | null;
    return j && typeof j === 'object' && j.version === 1 && j.users && typeof j.users === 'object' && !Array.isArray(j.users)
      ? { version: 1, users: j.users }
      : null;
  },
};
const readFile = (cfg: Config) => readJson(fileFor(cfg), store);

export function recordSignIn(
  cfg: Config, t: Pick<StoredTokens, 'userId' | 'username' | 'displayName'>, now: number = Date.now(),
): Promise<void> {
  return updateJson(fileFor(cfg), store, (f) => {
    const prev = f.users[t.userId];
    f.users[t.userId] = {
      ...prev,
      userId: t.userId,
      username: t.username ?? '',
      displayName: t.displayName,
      role: toRole(prev?.role),
      firstSeen: prev?.firstSeen ?? now,
      lastSeen: now,
    };
  }).then(() => undefined);
}

/** The role stored in users.json, ignoring ADMIN_USERS. */
export async function getStoredRole(cfg: Config, userId: string): Promise<Role> {
  const f = await readFile(cfg);
  return toRole((Object.hasOwn(f.users, userId) ? f.users[userId] : undefined)?.role);
}

export async function listUsers(cfg: Config): Promise<(UserRecord & { lockedBySetting: boolean; effectiveRole: Role })[]> {
  const f = await readFile(cfg);
  return Object.values(f.users)
    .map((r) => {
      const lockedBySetting = isAdmin(cfg, r);
      return { ...r, lockedBySetting, effectiveRole: lockedBySetting ? 'superadmin' : toRole(r.role) };
    })
    .sort((a, b) => b.lastSeen - a.lastSeen);
}

// Salesforce user ids are 15 or 18 alphanumerics; the pattern is lenient on length only for short test ids.
const USER_ID = /^[A-Za-z0-9]{1,18}$/;

export function setRole(cfg: Config, actorId: string, userId: string, role: Role): Promise<void> {
  return updateJson(fileFor(cfg), store, (f) => {
    const target = USER_ID.test(userId) && Object.hasOwn(f.users, userId) ? f.users[userId] : undefined;
    if (!target) throw new Error('NOT_FOUND');
    if (isAdmin(cfg, target)) throw new Error('LOCKED');
    if (role !== 'superadmin' && target.role === 'superadmin') {
      const others = Object.values(f.users).filter((r) => r.userId !== userId && (r.role === 'superadmin' || isAdmin(cfg, r)));
      if (others.length === 0) throw new Error('LAST_SUPERADMIN');
    }
    f.users[userId] = { ...target, role, roleUpdatedAt: Date.now(), roleUpdatedBy: actorId };
  }).then(() => undefined);
}
