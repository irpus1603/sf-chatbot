// Structured JSON-lines logger. Callers pass only non-sensitive fields
// (no question text, filter values, result rows or tokens).
export const log = {
  info(fields: Record<string, unknown>): void {
    process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level: 'info', ...fields })}\n`);
  },
};
export type Logger = typeof log;
