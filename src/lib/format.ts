/* Pure display helpers shared by the server (answer composing) and the client (chart, cards).
   No server imports here. */
type Locale = 'en' | 'id';

const numberFormat = (locale: Locale) => new Intl.NumberFormat(locale === 'id' ? 'id-ID' : 'en-US', { notation: 'compact', maximumFractionDigits: 1 });

export function formatValue(v: number | null, dataType: string, locale: Locale, currency: string): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const n = numberFormat(locale).format(v).replace(/\u00a0/g, ' ');
  if (dataType === 'currency') return `${currency === 'IDR' ? 'Rp' : currency} ${n}`;
  if (dataType === 'percent') return `${n}%`;
  return n;
}

const DEFAULT_PERIOD = { en: "the report's default period", id: 'periode bawaan laporan' } as const;
const LITERALS = {
  en: {
    THIS_FISCAL_QUARTER: 'this fiscal quarter', LAST_FISCAL_QUARTER: 'last fiscal quarter', NEXT_FISCAL_QUARTER: 'next fiscal quarter',
    THIS_FISCAL_YEAR: 'this fiscal year', LAST_FISCAL_YEAR: 'last fiscal year',
    THIS_QUARTER: 'this quarter', LAST_QUARTER: 'last quarter', THIS_YEAR: 'this year', LAST_YEAR: 'last year',
    THIS_MONTH: 'this month', LAST_MONTH: 'last month',
  },
  id: {
    THIS_FISCAL_QUARTER: 'kuartal fiskal ini', LAST_FISCAL_QUARTER: 'kuartal fiskal lalu', NEXT_FISCAL_QUARTER: 'kuartal fiskal depan',
    THIS_FISCAL_YEAR: 'tahun fiskal ini', LAST_FISCAL_YEAR: 'tahun fiskal lalu',
    THIS_QUARTER: 'kuartal ini', LAST_QUARTER: 'kuartal lalu', THIS_YEAR: 'tahun ini', LAST_YEAR: 'tahun lalu',
    THIS_MONTH: 'bulan ini', LAST_MONTH: 'bulan lalu',
  },
} as const;

// Readable period label made by code from the effective date range (the LLM never writes it).
export function periodLabel(dateRange: string, locale: Locale): string {
  const range = dateRange.trim();
  if (!range) return DEFAULT_PERIOD[locale];
  const lit = (LITERALS[locale] as Record<string, string>)[range];
  if (lit) return lit;
  const m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(range);
  if (m) {
    const [start, end] = [m[1], m[2]].map((s) => new Date(`${s}T00:00:00Z`));
    // An impossible date (2025-13-01) would make Intl throw during render: fall back instead.
    const real = (d: Date, s: string) => !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
    if (!real(start, m[1]) || !real(end, m[2])) return DEFAULT_PERIOD[locale];
    const f = new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    return `${f.format(start)} – ${f.format(end)}`;
  }
  return range;
}

