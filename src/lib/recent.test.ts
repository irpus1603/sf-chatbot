// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRecent, pushRecent, RECENT_KEY } from './recent';
import { subscribeStored } from './storage';

beforeEach(() => localStorage.clear());

describe('recent questions', () => {
  it('uses the cb_recent key', () => {
    pushRecent('a');
    expect(RECENT_KEY).toBe('cb_recent');
    expect(JSON.parse(localStorage.getItem('cb_recent') ?? '[]')).toEqual(['a']);
  });
  it('puts the newest first and removes duplicates', () => {
    pushRecent('a'); pushRecent('b'); pushRecent('a');
    expect(getRecent()).toEqual(['a', 'b']);
  });
  it('keeps at most 10', () => {
    for (let i = 1; i <= 12; i++) pushRecent(`q${i}`);
    const r = getRecent();
    expect(r).toHaveLength(10);
    expect(r[0]).toBe('q12');
    expect(r[9]).toBe('q3');
  });
  it('tolerates corrupt JSON and non-array values', () => {
    localStorage.setItem('cb_recent', '{not json');
    expect(getRecent()).toEqual([]);
    localStorage.setItem('cb_recent', '{"a":1}');
    expect(getRecent()).toEqual([]);
    pushRecent('x');
    expect(getRecent()).toEqual(['x']);
  });
  it('ignores blank questions and notifies subscribers on push', () => {
    const cb = vi.fn();
    const off = subscribeStored(cb);
    pushRecent('   ');
    expect(cb).not.toHaveBeenCalled();
    pushRecent('hello');
    expect(cb).toHaveBeenCalledTimes(1);
    off();
  });
});
