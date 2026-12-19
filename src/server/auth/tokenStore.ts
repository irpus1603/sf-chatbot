import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '@/server/config';
import { seal, open } from '@/server/crypto';

export type StoredTokens = {
  userId: string;
  instanceUrl: string;
  accessToken: string;
  refreshToken: string;
  displayName: string;
  issuedAt: number;
};

function fileFor(cfg: Config, userId: string): string {
  const h = createHash('sha256').update(userId).digest('hex');
  return path.join(cfg.dataDir, 'tokens', `${h}.json`);
}

export async function saveTokens(cfg: Config, t: StoredTokens): Promise<void> {
  const file = fileFor(cfg, t.userId);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify({ v: 1, data: seal(JSON.stringify(t), cfg.tokenKey) }), { mode: 0o600 });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

export async function getTokens(cfg: Config, userId: string): Promise<StoredTokens | null> {
  let raw: string;
  try {
    raw = await fs.readFile(fileFor(cfg, userId), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return JSON.parse(open(JSON.parse(raw).data, cfg.tokenKey)) as StoredTokens;
}

export async function deleteTokens(cfg: Config, userId: string): Promise<void> {
  await fs.rm(fileFor(cfg, userId), { force: true });
}
