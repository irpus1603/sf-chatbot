import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '@/server/config';
import type { StoredTokens } from '@/server/auth/tokenStore';
import { isAdmin } from '@/server/auth/admin';
import { log } from '@/server/log';

export type Role = 'superadmin' | 'user';
export type UserRecord = {
  userId: string; username: string; displayName: string; role: Role;
  firstSeen: number; lastSeen: number; roleUpdatedAt?: number; roleUpdatedBy?: string;
};
type StoredFile = { version: 1; users: Record<string, UserRecord> };

const fileFor = (cfg: Config) => path.join(cfg.dataDir, 'settings', 'users.json');
const empty = (): StoredFile => ({ version: 1, users: {} });

/** Reads fresh. Corrupt JSON is moved aside and reads as empty; other read errors read as empty. */
async function readFile(cfg: Config): Promise<StoredFile> {
  const file = fileFor(cfg);
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log.info({ event: 'users_unreadable' });
    return empty();
  }
  try {
    const j = JSON.parse(raw) as Partial<StoredFile>;
    if (j && typeof j === 'object' && j.version === 1 && j.users && typeof j.users === 'object' && !Array.isArray(j.users)) {
      return { version: 1, users: j.users };
    }
  } catch { /* corrupt, handled below */ }
  try {
    const aside = `${file}.corrupt-${Date.now()}`;
    await fs.rename(file, aside);
    await fs.chmod(aside, 0o600);
    log.info({ event: 'users_corrupt_moved' });
  } catch { /* already moved by a concurrent reader */ }
  return empty();
}

async function writeFile(cfg: Config, data: StoredFile): Promise<void> {
  const file = fileFor(cfg);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

let chain: Promise<unknown> = Promise.resolve();
/** Serialised so concurrent writes cannot lose each other's change. */
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn);
  chain = run.catch(() => undefined);
  return run;
}

export function recordSignIn(
  cfg: Config, t: Pick<StoredTokens, 'userId' | 'username' | 'displayName'>, now: number = Date.now(),
): Promise<void> {
  return enqueue(async () => {
    const f = await readFile(cfg);
    const prev = f.users[t.userId];
    f.users[t.userId] = {
      ...prev,
      userId: t.userId,
      username: t.username ?? '',
      displayName: t.displayName,
      role: prev?.role === 'superadmin' ? 'superadmin' : 'user',
      firstSeen: prev?.firstSeen ?? now,
      lastSeen: now,
    };
    await writeFile(cfg, f);
  });
}

/** The role stored in users.json, ignoring ADMIN_USERS. */
export async function getStoredRole(cfg: Config, userId: string): Promise<Role> {
  const f = await readFile(cfg);
  return f.users[userId]?.role === 'superadmin' ? 'superadmin' : 'user';
}

export async function listUsers(cfg: Config): Promise<(UserRecord & { lockedBySetting: boolean; effectiveRole: Role })[]> {
  const f = await readFile(cfg);
  return Object.values(f.users)
    .map((r) => {
      const lockedBySetting = isAdmin(cfg, r);
      return { ...r, lockedBySetting, effectiveRole: (lockedBySetting || r.role === 'superadmin' ? 'superadmin' : 'user') as Role };
    })
    .sort((a, b) => b.lastSeen - a.lastSeen);
}

export function setRole(cfg: Config, actorId: string, userId: string, role: Role): Promise<void> {
  return enqueue(async () => {
    const f = await readFile(cfg);
    const target = f.users[userId];
    if (!target) throw new Error('NOT_FOUND');
    if (isAdmin(cfg, target)) throw new Error('LOCKED');
    if (role === 'user' && target.role === 'superadmin') {
      const others = Object.values(f.users).filter((r) => r.userId !== userId && (r.role === 'superadmin' || isAdmin(cfg, r)));
      if (others.length === 0) throw new Error('LAST_SUPERADMIN');
    }
    f.users[userId] = { ...target, role, roleUpdatedAt: Date.now(), roleUpdatedBy: actorId };
    await writeFile(cfg, f);
  });
}
