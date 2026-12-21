// Number-leak check for record text: does a text repeat a value from a currency, percent or number
// column (or a history OldValue/NewValue) of the tables it came with? Shared by the Salesforce agent
// and the chatbot, so it stays free of either side's tool stack.

/** The table shape the check needs: columns with a field and a Salesforce type, and the rows. */
export type LeakTable = { columns: { field: string; type: string }[]; rows: unknown[][] };

const NUMERIC_TYPES = new Set(['currency', 'percent', 'double', 'int', 'long']);
const digits = (s: string) => s.replace(/\D/g, '');
const TOKEN = /\d+(?:[.,]\d+)*/g;

function numericValues(tables: LeakTable[]): Set<string> {
  const out = new Set<string>();
  for (const t of tables) {
    // History rows hold old/new values of any field as text: a changed amount must not escape the check.
    const history = t.columns.some((c) => c.field === 'OldValue') && t.columns.some((c) => c.field === 'NewValue');
    t.columns.forEach((c, i) => {
      if (!NUMERIC_TYPES.has(c.type) && !(history && (c.field === 'OldValue' || c.field === 'NewValue'))) return;
      for (const row of t.rows) {
        const v = row[i];
        if (typeof v !== 'number' && typeof v !== 'string') continue;
        const s = String(v).trim();
        if (s === '' || !Number.isFinite(Number(s))) continue;
        const whole = digits(s);
        if (whole) out.add(whole);
        const int = digits(s.split('.')[0]);
        if (int) out.add(int);
      }
    });
  }
  return out;
}

export function leaksNumbers(text: string, tables: LeakTable[]): boolean {
  const values = numericValues(tables);
  if (!values.size) return false;
  // Spaced thousands ("1 500 000", also with U+00A0 or U+202F) become one token. Tokens are checked both
  // joined and as written, so a join cannot hide a short value ("2026 500" must still match 500).
  const joined = text.replace(/(\d)[ \u00A0\u202F](?=\d{3}(?!\d))/g, '$1');
  const tokens = [...(joined.match(TOKEN) ?? []), ...(text.match(TOKEN) ?? [])];
  return tokens.some((tok) => {
    if (values.has(digits(tok))) return true;
    // A last group that is not 3 digits long is a decimal part ("1,500,000.00", "1.500.000,5"): compare the integer part too.
    const m = /^(.*\d)[.,](\d{1,2}|\d{4,})$/.exec(tok);
    return !!m && values.has(digits(m[1]));
  });
}
