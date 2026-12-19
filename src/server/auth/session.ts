import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Config } from '@/server/config';

export const SESSION_COOKIE = 'cb_session';
export const SESSION_TTL_MS = 4 * 60 * 60 * 1000;

function sign(cfg: Config, payload: string): string {
  return createHmac('sha256', cfg.sessionSecret).update(payload).digest('base64url');
}

export function createSessionCookie(cfg: Config, userId: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ userId, exp: now + SESSION_TTL_MS })).toString('base64url');
  return `${payload}.${sign(cfg, payload)}`;
}

export function readSessionCookie(cfg: Config, value: string | undefined, now = Date.now()): { userId: string } | null {
  if (!value) return null;
  const parts = value.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = Buffer.from(sign(cfg, payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof p.userId !== 'string' || typeof p.exp !== 'number' || now >= p.exp) return null;
    return { userId: p.userId };
  } catch {
    return null;
  }
}
