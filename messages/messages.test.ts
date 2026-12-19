import { describe, expect, it } from 'vitest';
import en from './en.json';
import id from './id.json';

function keys(o: unknown, prefix = ''): string[] {
  if (o === null || typeof o !== 'object') return [prefix];
  return Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

describe('messages', () => {
  it('en and id have identical key sets', () => {
    expect(keys(id).sort()).toEqual(keys(en).sort());
  });
  it('no value is empty', () => {
    for (const m of [en, id]) for (const k of keys(m)) expect(k.length).toBeGreaterThan(0);
    const flat = (o: unknown): string[] =>
      typeof o === 'string' ? [o] : Object.values(o as Record<string, unknown>).flatMap(flat);
    for (const m of [en, id]) for (const v of flat(m)) expect(v.trim()).not.toBe('');
  });
});
