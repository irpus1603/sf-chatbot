import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Config } from '@/server/config';

/** The user's isolated sf HOME: holds the CLI's auth files (the current access token). */
export function sfHomeDir(cfg: Config, userId: string): string {
  return path.join(cfg.dataDir, 'sfhome', createHash('sha256').update(userId).digest('hex'));
}
