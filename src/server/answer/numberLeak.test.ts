import { describe, expect, it } from 'vitest';
import { leaksNumbers } from './numberLeak';

const t = (type: string, field: string, v: string | number) => ({ columns: [{ field, type }], rows: [[v]] });
const history = { columns: [{ field: 'Field', type: 'string' }, { field: 'OldValue', type: 'anyType' }, { field: 'NewValue', type: 'anyType' }], rows: [['Amount', '1000', '2500']] };

describe('leaksNumbers', () => {
  it('flags a numeric cell value in any common spelling', () => {
    const tables = [t('currency', 'TotalAmount', 1500000)];
    for (const s of ['1500000', '1,500,000', '1.500.000', '1 500 000', '1,500,000.00', '1.500.000,5']) expect(leaksNumbers(`Total ${s}`, tables)).toBe(true);
    expect(leaksNumbers('Order 00012345 is open', tables)).toBe(false);
  });
  it('ignores text and id columns and catches history old/new values', () => {
    expect(leaksNumbers('Order 00012345', [t('string', 'OrderNumber', '00012345')])).toBe(false);
    expect(leaksNumbers('It went from 1,000 to 2,500', [history])).toBe(true);
    expect(leaksNumbers('anything 5', [])).toBe(false);
  });
  it('a spaced-digit join does not hide a short value next to a year', () => {
    const tables = [t('currency', 'TotalAmount', 500)];
    expect(leaksNumbers('In 2026 500 was billed', tables)).toBe(true);
    expect(leaksNumbers('In 2026\u00A0500 was billed', tables)).toBe(true);
    expect(leaksNumbers('In 2026 nothing was billed', tables)).toBe(false);
  });
});
