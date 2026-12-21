export type UserCtx = { userId: string; instanceUrl: string; accessToken: string };

export type DateLiteral =
  | 'THIS_FISCAL_QUARTER' | 'LAST_FISCAL_QUARTER' | 'NEXT_FISCAL_QUARTER'
  | 'THIS_FISCAL_YEAR' | 'LAST_FISCAL_YEAR'
  | 'THIS_QUARTER' | 'LAST_QUARTER' | 'THIS_YEAR' | 'LAST_YEAR'
  | 'THIS_MONTH' | 'LAST_MONTH';
export type DateRange = { literal: DateLiteral } | { start: string; end: string }; // ISO yyyy-mm-dd

export type FilterOp = 'equals' | 'notEqual' | 'contains' | 'greaterThan' | 'lessThan';
export type ExtraFilter = { field: string; operator: FilterOp; value: string };

export type ReportFormat = 'SUMMARY' | 'MATRIX' | 'TABULAR' | 'MULTI_BLOCK';
export type ReportInfo = {
  id: string; name: string; description: string; folder: string; format: ReportFormat;
  supported: boolean;                       // SUMMARY or MATRIX
  groupings: { field: string; label: string; level: number; axis: 'down' | 'across' }[];
  aggregates: { key: string; label: string; dataType: string; uniqueCount: boolean }[];
  dateFilter: { column: string; label: string; defaultLiteral: string } | null;
  filterableFields: { field: string; label: string; dataType: string }[]; // detail + grouping columns
  url: string;                              // `${instanceUrl}/lightning/r/Report/${id}/view`
  notes: string;                            // admin notes from the catalog
  added: boolean;                           // added by an admin from outside the chatbot folders
};

export type GroupedRow = {
  groups: { field: string; label: string; value: string }[];  // outer → inner
  values: Record<string, number | null>;                      // aggregate key → value
};
export type GroupedResult = {
  reportId: string; reportName: string; url: string; fetchedAt: string;
  rows: GroupedRow[];                         // leaf groups only
  subtotals: GroupedRow[];                    // non-leaf groups, same shape; for MATRIX also each down-leaf total (across summed)
  grandTotal: Record<string, number | null>;
  effective: { dateRange: string; filters: string[] };  // human-readable
};

export type ErrorCode =
  | 'NO_MATCH' | 'NO_DATA' | 'NO_ACCESS' | 'SESSION_EXPIRED' | 'SF_UNAVAILABLE'
  | 'LLM_ERROR' | 'LLM_NOT_CONFIGURED' | 'INVALID_TOOL_INPUT'
  | 'CHAT_FULL' // the chat already has the maximum number of turns
  | 'AUTH_ERROR' // Salesforce sign-in misconfigured (token endpoint error other than invalid_grant)
  | 'SETTINGS_CORRUPT' // the agent settings file is unreadable JSON or fails its schema
  | 'INVALID_INPUT' // agent settings input failed validation
  | 'AGENT_UNAVAILABLE'; // chat only: an ask_salesforce call failed with SF_UNAVAILABLE and the turn ended on it
export class AppError extends Error { constructor(public code: ErrorCode, message: string, public detail?: unknown) { super(message); } }
