import { describe, expect, it } from 'vitest';
import { toLlmError } from './errors';

describe('toLlmError', () => {
  it('keeps an HTTP status', () => {
    expect(toLlmError(Object.assign(new Error('x'), { status: 429 })).detail).toEqual({ status: 429 });
  });
  it('reads the status from a wrapped cause (apiKey function errors)', () => {
    expect(toLlmError(Object.assign(new Error('x'), { cause: { status: 401 } })).detail).toEqual({ status: 401 });
  });
  it('keeps only the network code of a connection failure, never its message', () => {
    const err = Object.assign(new Error('Connection error.'), { cause: Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT', message: 'secret host' } }) });
    const e = toLlmError(err);
    expect(e.detail).toEqual({ status: 0, net: 'ETIMEDOUT' });
    expect(JSON.stringify(e)).not.toContain('secret host');
  });
  it('drops a code that is not a plain error code', () => {
    expect(toLlmError({ cause: { code: 'not a code!' } }).detail).toBeUndefined();
  });
});
