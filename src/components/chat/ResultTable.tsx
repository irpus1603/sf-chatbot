'use client';

import { useLocale } from 'next-intl';
import type { Answer } from '@/server/answer/compose';

/* Exact figures (not abbreviated), formatted for the locale. */
export function ResultTable({ table, label }: { table: Answer['table']; label: string }) {
  const locale = useLocale();
  const nf = new Intl.NumberFormat(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 2 });
  const numeric = (i: number) => table.rows.some((r) => typeof r[i] === 'number');
  return (
    <div className="c-table-wrap" tabIndex={0} role="region" aria-label={label}>
      <table className="c-table">
        <thead>
          <tr>{table.columns.map((c, i) => <th key={i} scope="col" className={numeric(i) ? 'is-num' : undefined}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((cell, ci) => (
                <td key={ci} className={typeof cell === 'number' ? 'is-num' : undefined}>
                  {typeof cell === 'number' ? nf.format(cell) : cell === null ? '—' : cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
