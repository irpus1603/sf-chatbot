'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Answer } from '@/server/answer/compose';

/* One looked-up records table: its title above (and the agent's note under it, muted), the same table styles as the results table,
   scrolling sideways on narrow screens. Booleans arrive as 'true'/'false' text. */
export function RecordsTable({ records }: { records: Answer['records'][number] }) {
  const locale = useLocale();
  const t = useTranslations('chat.records');
  const nf = new Intl.NumberFormat(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 2 });
  const numeric = (i: number) => records.rows.some((r) => typeof r[i] === 'number');
  const show = (cell: string | number | null) => {
    if (typeof cell === 'number') return nf.format(cell);
    if (cell === null) return '—';
    if (cell === 'true') return t('yes');
    if (cell === 'false') return t('no');
    return cell;
  };
  return (
    <section className="c-records">
      <h3 className="c-card__caption">{records.title}</h3>
      {records.note && <p className="c-records__note">{records.note}</p>}
      <div className="c-table-wrap" tabIndex={0} role="region" aria-label={records.title}>
        <table className="c-table">
          <thead>
            <tr>{records.columns.map((c, i) => <th key={i} scope="col" className={numeric(i) ? 'is-num' : undefined}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {records.rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((cell, ci) => <td key={ci} className={typeof cell === 'number' ? 'is-num' : undefined}>{show(cell)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
