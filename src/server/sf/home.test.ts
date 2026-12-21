import { describe, it, expect } from 'vitest';
import path from 'node:path';
import type { Config } from '@/server/config';
import { sfHomeDir } from './home';

describe('sfHomeDir', () => {
  it('lives under cfg.sfHomeRoot', () => {
    const cfg = { sfHomeRoot: path.join('/x', 'root'), dataDir: '/ignored' } as Config;
    const dir = sfHomeDir(cfg, 'u1');
    expect(dir.startsWith(cfg.sfHomeRoot + path.sep)).toBe(true);
    expect(dir).not.toContain('ignored');
  });
});
