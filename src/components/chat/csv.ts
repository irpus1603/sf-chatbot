import type { Answer } from '@/server/answer/compose';

/* CSV of the grouped totals shown on screen (no detail rows exist client-side). Text cells that
   start with = + - @ are prefixed with ' so a spreadsheet never runs them as a formula. */
const cell = (v: string | number | null): string => {
  if (v === null) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function buildCsv(table: Answer['table']): string {
  return [table.columns, ...table.rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
