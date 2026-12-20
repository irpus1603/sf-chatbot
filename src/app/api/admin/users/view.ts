import type { Config } from '@/server/config';
import { listUsers } from '@/server/auth/users';

export async function usersView(cfg: Config) {
  const users = await listUsers(cfg);
  return {
    users: users.map((u) => ({
      userId: u.userId, username: u.username, displayName: u.displayName, role: u.role,
      effectiveRole: u.effectiveRole, lockedBySetting: u.lockedBySetting, lastSeen: u.lastSeen,
    })),
  };
}
