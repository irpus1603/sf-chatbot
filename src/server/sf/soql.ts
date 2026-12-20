// SOQL escapes string literals with a backslash: \\ first, then \'.
export const soqlEscape = (s: string): string => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
export const soqlString = (s: string): string => `'${soqlEscape(s)}'`;
