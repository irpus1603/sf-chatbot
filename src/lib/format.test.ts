import { describe, expect, it } from 'vitest';
import { periodLabel } from './format';

describe('periodLabel', () => {
  it('formats literals and real custom ranges', () => {
    expect(periodLabel('THIS_YEAR', 'en')).toBe('this year');
    expect(periodLabel('2026-10-01..2026-12-31', 'en')).toBe('1 Oct 2026 – 31 Dec 2026');
  });
  it('never throws on an impossible date and falls back to a neutral label', () => {
    for (const locale of ['en', 'id'] as const) {
      expect(() => periodLabel('2025-13-01..2025-13-31', locale)).not.toThrow();
      expect(periodLabel('2025-13-01..2025-13-31', locale)).toBe(periodLabel('', locale));
      expect(periodLabel('2025-02-30..2025-03-01', locale)).toBe(periodLabel('', locale));
    }
  });
});
