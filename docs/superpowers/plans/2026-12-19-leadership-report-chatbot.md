# Leadership Report Chatbot (v1 sandbox pilot) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A bilingual (EN/ID) chat web app where leadership signs in with Salesforce and asks
questions that are answered only from Reports in the "AI Chatbot – Leadership" folder of the
cpqpro sandbox, with a validated ApexCharts chart and a source footer on every answer.

**Architecture:** One Next.js app (TypeScript). Browser UI in `src/app` and `src/components`.
Server code in `src/server`, used by route handlers:
- OAuth PKCE sign-in, with tokens stored encrypted;
- an `sf` CLI runner that keeps each user's sign-in separate;
- Report tools (`list_reports`, `describe_report`, `run_report`);
- a provider-neutral LLM orchestrator;
- an answer composer that fills every number from the Salesforce result. The LLM picks
  Report, period, chart fields and wording; code supplies every figure.

**Tech Stack:** Next.js 16.5, React 19.3, Tailwind 4, next-intl 4.14, apexcharts 4.7 +
react-apexcharts 1.7 (same versions as cpass-portal), zod, `openai` SDK (OpenAI and DeepSeek),
`@anthropic-ai/sdk`, Vitest + Testing Library, pnpm, Salesforce CLI `sf` ≥ 2.158.

**Spec:** `docs/superpowers/specs/2026-12-19-leadership-report-chatbot-design.md`

## Global Constraints

- Salesforce org: sandbox `https://b2b-io--cpqpro.sandbox.my.salesforce.com` only (v1 is a sandbox pilot).
- Salesforce REST API version: `v62.0` (verified against the sandbox).
- Report folder name(s) come from config `CHATBOT_FOLDERS`, default `AI Chatbot – Leadership`.
- Read-only: no Salesforce write calls anywhere.
- The chatbot never asks for, receives or stores Salesforce passwords. Sign-in is OAuth web server flow with PKCE on Salesforce's page, scopes `api refresh_token`.
- The browser never receives Salesforce tokens. Refresh tokens are stored encrypted (AES-256-GCM).
- `sf` is always started with `execFile` (no shell), from fixed argument templates. Raw LLM text never becomes a CLI argument.
- The LLM never produces a figure: every number shown comes from the Analytics API result, and only sorting, top-N and percent-of-grand-total are computed, in code. Never compute a share for unique-count aggregates (`u!` prefix).
- `run_report` never changes groupings and never removes Report filters; it only overrides the standard date filter and appends filters.
- Return grouped totals only. No detail rows in tool output, logs, downloads or LLM context.
- Logs record question, Report ID, filters, timings and error codes, never result rows or tokens.
- Cache `list_reports` and `describe_report` per user for 300 seconds.
- UI strings live only in `messages/en.json` and `messages/id.json`. The LLM answers in the UI locale.
- Colours only from the copied cpass-portal `tokens.css` and `glass.css`; no hex values in components. Brand yellow `--brand` is a fill only, never used as text.
- Currency: IDR, abbreviated K/M/B (EN) and rb/jt/M (ID) via `Intl.NumberFormat` compact notation per locale.
- Session cookie: httpOnly, secure, SameSite=Lax, absolute lifetime 4 hours (the spec's "shorter session").

## Review Focus

1. **Report with custom filter logic** (`reportBooleanFilter` like `1 AND (2 OR 3)`): appending a filter must extend the logic (`(1 AND (2 OR 3)) AND 4`). Otherwise Salesforce rejects the run or ignores the filter. Test in Task 6.
2. **LLM writes a raw number in its text** instead of a placeholder: the composer must reject it and fall back to the plain template text. Otherwise a made-up figure reaches leadership. Test in Task 9.
3. **Access token expires mid-session:** the first 401 from `sf` triggers one refresh, saves the new tokens and logs the CLI in again; a second failure returns `SESSION_EXPIRED`. Test in Task 4.
4. **Two users asking at the same time:** each `sf` call must run as its own user. Integration test in Task 4.
5. **A Report removed from the folder or no longer shared with the user, while still in the 5-minute cache:** a Salesforce 403/404 on run must become `NO_ACCESS`, not a crash or a stale answer. Test in Task 6.

---

## File Structure

```
.env.example                      config keys (no values)
src/server/config.ts              zod-validated env → Config
src/server/types.ts               shared server types (below)
src/server/crypto.ts              AES-256-GCM seal/open
src/server/auth/tokenStore.ts     encrypted per-user token files in DATA_DIR/tokens
src/server/auth/session.ts        signed session cookie (userId, exp)
src/server/auth/oauth.ts          PKCE authorize URL, code exchange, refresh
src/server/auth/userContext.ts    session → UserCtx (with refresh)
src/server/sf/cli.ts              runSf(): isolated per-user sf execution
src/server/sf/reports.ts          listReports / describeReport (+cache)
src/server/sf/runReport.ts        buildRunBody / runReport / shapeFactMap
src/server/tools/tools.ts         tool JSON schemas + dispatchTool() with validation
src/server/llm/types.ts           provider-neutral LLM interface
src/server/llm/openaiCompat.ts    OpenAI + DeepSeek adapter
src/server/llm/anthropic.ts       Claude adapter
src/server/llm/index.ts           getProvider(config)
src/server/answer/compose.ts      placeholders, number-leak check, chart validation, transforms, follow-ups
src/server/orchestrator.ts        tool loop → AnswerEvent stream
src/server/log.ts                 structured logger (no rows)
src/app/api/auth/{login,callback,logout}/route.ts
src/app/api/chat/route.ts         POST → NDJSON stream of ChatEvent
src/app/api/reports/route.ts      GET → sidebar list
src/styles/tokens.css, glass.css  copied from cpass-portal (header notes the source)
src/i18n/*, messages/{en,id}.json next-intl setup
src/app/[locale]/login/page.tsx
src/app/[locale]/(app)/layout.tsx, page.tsx
src/components/shell/Sidebar.tsx, TopBar.tsx
src/components/chat/{AskBox,ProgressSteps,AnswerCard,ChartView,ResultTable,SourceFooter,FollowUpChips,ErrorNotice}.tsx
src/lib/chatClient.ts             fetch + NDJSON reader, recent questions in localStorage
evals/leadership-questions.json, scripts/eval-llm.ts
docs/SETUP-SANDBOX.md
```

### Shared types (`src/server/types.ts`), the contract between tasks

```ts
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
};

export type GroupedRow = {
  groups: { field: string; label: string; value: string }[];  // outer → inner
  values: Record<string, number | null>;                      // aggregate key → value
};
export type GroupedResult = {
  reportId: string; reportName: string; url: string; fetchedAt: string;
  rows: GroupedRow[];                         // leaf groups only
  subtotals: GroupedRow[];                    // one per non-leaf group, same shape
  grandTotal: Record<string, number | null>;
  effective: { dateRange: string; filters: string[] };  // human-readable
};

export type ErrorCode =
  | 'NO_MATCH' | 'NO_DATA' | 'NO_ACCESS' | 'SESSION_EXPIRED' | 'SF_UNAVAILABLE'
  | 'LLM_ERROR' | 'INVALID_TOOL_INPUT';
export class AppError extends Error { constructor(public code: ErrorCode, message: string, public detail?: unknown) { super(message); } }
```

---

### Task 1: Project scaffold, config, git

**Files:**
- Create: Next.js app at repo root, `.gitignore`, `.env.example`, `vitest.config.ts`, `src/server/config.ts`, `src/server/types.ts`
- Test: `src/server/config.test.ts`

**Interfaces:**
- Produces: `loadConfig(env: NodeJS.ProcessEnv = process.env): Config`, the `Config` type below, and all types in `src/server/types.ts` (copied verbatim from above).

```ts
type Config = {
  sfLoginUrl: string;        // SF_LOGIN_URL, default https://b2b-io--cpqpro.sandbox.my.salesforce.com
  sfClientId: string;        // SF_CLIENT_ID (required)
  sfCallbackUrl: string;     // SF_CALLBACK_URL (required)
  sfApiVersion: string;      // SF_API_VERSION, default 'v62.0'
  sfBin: string;             // SF_BIN, default 'sf'
  chatbotFolders: string[];  // CHATBOT_FOLDERS, comma-separated, default ['AI Chatbot – Leadership']
  dataDir: string;           // DATA_DIR, default './.data'
  sessionSecret: string;     // SESSION_SECRET, ≥32 chars (required)
  tokenKey: Buffer;          // TOKEN_ENC_KEY, base64 of exactly 32 bytes (required)
  llmProvider: 'openai' | 'anthropic' | 'deepseek'; // LLM_PROVIDER (required)
  llmModel: string;          // LLM_MODEL (required)
  llmApiKey: string;         // LLM_API_KEY (required)
  currency: string;          // CURRENCY, default 'IDR'
};
```

- [ ] **Step 1:** Run `git init` in the repo root. Scaffold with `pnpm create next-app@16.5.1 . --ts --tailwind --app --src-dir --eslint --use-pnpm --no-import-alias`. Pin `react`/`react-dom` 19.3.0, then add `next-intl@4.14.9 apexcharts@4.7.0 react-apexcharts@1.7.0 zod openai @anthropic-ai/sdk` and dev deps `vitest @vitejs/plugin-react jsdom @testing-library/react @testing-library/user-event`. Add the script `"test": "vitest run"`.
- [ ] **Step 2:** `.gitignore` adds `.env*` (except `.env.example`), `.data/`, `.claude/sessions/`, `.superpowers/`. `.env.example` lists every key in `Config` with no values.
- [ ] **Step 3: Write failing tests** in `src/server/config.test.ts`:
  - `loadConfig` with all required keys returns the defaults: `sfApiVersion === 'v62.0'`, `chatbotFolders` deep-equals `['AI Chatbot – Leadership']`, `currency === 'IDR'`.
  - `CHATBOT_FOLDERS='A, B'` gives `['A','B']`.
  - It throws when `TOKEN_ENC_KEY` decodes to anything other than 32 bytes, when `SESSION_SECRET` is shorter than 32 characters, and when `LLM_PROVIDER='gemini'`.
- [ ] **Step 4:** Run `pnpm test src/server/config.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 5:** Implement `loadConfig` with a zod schema. Create `types.ts` exactly as in the contract.
- [ ] **Step 6:** Run `pnpm test`. Expected: PASS.
- [ ] **Step 7:** Commit with `git add -A && git commit -m "chore: scaffold Next.js app, config and shared types"`.

### Task 2: Encryption, token store, session cookie

**Files:**
- Create: `src/server/crypto.ts`, `src/server/auth/tokenStore.ts`, `src/server/auth/session.ts`
- Test: `src/server/auth/auth-store.test.ts`

**Interfaces:**
- Consumes: `Config` (Task 1).
- Produces:
  - `seal(plain: string, key: Buffer): string`, which returns base64 of iv|tag|ciphertext.
  - `open(sealed: string, key: Buffer): string`
  - `type StoredTokens = { userId: string; instanceUrl: string; accessToken: string; refreshToken: string; displayName: string; issuedAt: number }`
  - `saveTokens(cfg, t: StoredTokens): Promise<void>`, `getTokens(cfg, userId): Promise<StoredTokens | null>`, `deleteTokens(cfg, userId): Promise<void>`. Files go in `DATA_DIR/tokens/<sha256(userId)>.json`, mode 0600.
  - `createSessionCookie(cfg, userId: string, now = Date.now()): string` and `readSessionCookie(cfg, value: string | undefined, now = Date.now()): { userId: string } | null`. The cookie is HMAC-SHA256 signed, name `cb_session`, with exp = now + 4h.

- [ ] **Step 1: Write failing tests:**
  - `open(seal(x,k),k) === x`. Opening with a different key throws, and so does a tampered ciphertext.
  - `saveTokens` then `getTokens` round-trips. The file on disk does not contain the string `refreshToken` value (it's encrypted), and its mode is `0o600`.
  - `getTokens` for an unknown user returns `null`.
  - A session cookie read at `now + 4h - 1ms` returns the user; at `now + 4h + 1ms` it returns `null`; a modified cookie returns `null`.
- [ ] **Step 2:** Run `pnpm test src/server/auth`. Expected: FAIL.
- [ ] **Step 3:** Implement with `node:crypto` (`aes-256-gcm`, 12-byte iv; `createHmac` and `timingSafeEqual` for the cookie).
- [ ] **Step 4:** Run `pnpm test src/server/auth`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: encrypted token store and signed session cookie`.

### Task 3: Salesforce OAuth (PKCE) routes

**Files:**
- Create: `src/server/auth/oauth.ts`, `src/server/auth/userContext.ts`, `src/app/api/auth/login/route.ts`, `src/app/api/auth/callback/route.ts`, `src/app/api/auth/logout/route.ts`
- Test: `src/server/auth/oauth.test.ts`

**Interfaces:**
- Consumes: Task 2 store and session.
- Produces:
  - `buildAuthorize(cfg): { url: string; verifier: string; state: string }`. The URL is `${sfLoginUrl}/services/oauth2/authorize` with `response_type=code`, `client_id`, `redirect_uri`, `scope=api refresh_token`, `code_challenge` (S256) and `state`.
  - `exchangeCode(cfg, code, verifier, fetchFn = fetch): Promise<StoredTokens>`. It POSTs to `/services/oauth2/token`. The `userId` is the last path segment of the `id` URL. `displayName` comes from GET `${instance_url}/services/oauth2/userinfo` `.name`.
  - `refreshTokens(cfg, t: StoredTokens, fetchFn = fetch): Promise<StoredTokens>`. A refresh failure throws `AppError('SESSION_EXPIRED')`.
  - `getUserCtx(cfg, cookieValue): Promise<{ ctx: UserCtx; tokens: StoredTokens }>`. With no session or no tokens it throws `AppError('SESSION_EXPIRED')`.
  - Routes:
    - `/api/auth/login` sets short-lived httpOnly cookies `cb_pkce` (verifier) and `cb_state`, then redirects to Salesforce.
    - `/api/auth/callback` checks `state`, exchanges the code, saves the tokens, sets `cb_session` and redirects to `/{locale}`.
    - `/api/auth/logout` deletes the tokens and the cookie, then redirects to `/{locale}/login`.

- [ ] **Step 1: Write failing tests** (with a fake `fetchFn`):
  - The authorize URL starts with `https://b2b-io--cpqpro.sandbox.my.salesforce.com/services/oauth2/authorize`, has `code_challenge_method=S256`, and the challenge equals the base64url SHA-256 of the verifier.
  - `exchangeCode` sends `grant_type=authorization_code`, `code_verifier` and `client_id`. It maps `id: 'https://x/id/00D.../005ABC'` to `userId '005ABC'`.
  - `refreshTokens` returns a new `accessToken` and keeps the `refreshToken` when the response doesn't include one. A response of 400 `invalid_grant` throws `AppError` with code `SESSION_EXPIRED`.
- [ ] **Step 2:** Run `pnpm test src/server/auth/oauth.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `oauth.ts`, `userContext.ts` and the three routes. In the callback, a state mismatch returns 400.
- [ ] **Step 4:** Run `pnpm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: Salesforce OAuth PKCE sign-in`.

### Task 4: Isolated per-user `sf` runner

**Files:**
- Create: `src/server/sf/cli.ts`
- Test: `src/server/sf/cli.test.ts`, `src/server/sf/cli.integration.test.ts`

**Interfaces:**
- Consumes: `UserCtx`, `Config`, `refreshTokens`, `saveTokens`.
- Produces:
  - `runSf(cfg, ctx: UserCtx, args: string[], opts?: { timeoutMs?: number; exec?: ExecFn; raw?: boolean }): Promise<unknown>`. It always appends `-o cb`.
  - Normal mode appends `--json` and returns the parsed `.result`.
  - `raw: true` is for `sf api request rest`, which prints the HTTP response body itself. It doesn't append `--json` and returns the parsed stdout. A Salesforce error body (an array with `errorCode`) is mapped like a CLI error.
  - `withRefresh<T>(cfg, tokens: StoredTokens, fn: (ctx: UserCtx) => Promise<T>): Promise<T>`. On `AppError('SESSION_EXPIRED')` from `fn`, it refreshes once, saves the tokens and calls `fn` again.

Isolation mechanism:
- Each user gets a home directory `DATA_DIR/sfhome/<sha256(userId)>` (mode 0700).
- Every `sf` process gets this environment: `HOME=<that dir>`, `SF_USE_GENERIC_UNIX_KEYCHAIN=true` (stores the key in that HOME, not the macOS keychain), `SF_AUTOUPDATE_DISABLE=true`, `SF_SKIP_NEW_VERSION_CHECK=true`, `SF_DISABLE_TELEMETRY=true`, and `PATH` from the parent.
- Before the first call, and whenever `ctx.accessToken` differs from the hash stored in `<home>/.cb-token-hash`, run `sf org login access-token -r <instanceUrl> -a cb -p --json` with `SF_ACCESS_TOKEN=<token>` in the environment. The token goes in the environment, never in argv.
- Calls for the same user run one at a time through an in-process per-user promise queue.

- [ ] **Step 1: Write failing unit tests** (with a fake `exec`):
  - `exec` is called with file `cfg.sfBin`, and argv contains no string equal to the access token.
  - `env.HOME` ends with `sha256(userId)`, and `env.SF_USE_GENERIC_UNIX_KEYCHAIN === 'true'`.
  - The first call runs the login, then the command. A second call with the same token skips the login. A call with a new token runs the login again.
  - An `sf` JSON error with name `INVALID_SESSION_ID` or status 401, or a raw body `[{errorCode:'INVALID_SESSION_ID'}]`, throws `AppError('SESSION_EXPIRED')`.
  - A raw body `[{errorCode:'INSUFFICIENT_ACCESS'}]` or `NOT_FOUND` throws `NO_ACCESS`. An `ENOENT` or timeout throws `SF_UNAVAILABLE`.
  - Calls for the same user never overlap: the fake exec records start and end times.
  - `withRefresh`: the first `fn` throws `SESSION_EXPIRED`, the refresh succeeds, the second `fn` result is returned and `saveTokens` is called once. If both fail, it throws `SESSION_EXPIRED` (Review Focus 3).
- [ ] **Step 2:** Run `pnpm test src/server/sf/cli.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement with `node:child_process.execFile` (never `exec`/`shell`), with a default timeout of 30000 ms.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Integration test** (`describe.skipIf(!process.env.SF_IT_TOKEN_A || !process.env.SF_IT_TOKEN_B)`). It runs two users at the same time with `Promise.all`, each calling `runSf(['org','display'])`, and asserts each result's `username` matches its own user (Review Focus 4). Document in `docs/SETUP-SANDBOX.md` how to get the two tokens: `sf org display -o <alias> --json` for two pilot users.
- [ ] **Step 6:** Commit: `feat: per-user isolated sf CLI runner`.

### Task 5: `listReports` and `describeReport`

**Files:**
- Create: `src/server/sf/reports.ts`, `src/server/sf/__fixtures__/describe-summary.json`, `src/server/sf/__fixtures__/describe-matrix.json`
- Test: `src/server/sf/reports.test.ts`

**Interfaces:**
- Consumes: `runSf`.
- Produces:
  - `listReports(cfg, ctx): Promise<ReportInfo[]>`. It runs the SOQL `SELECT Id, Name, Description, FolderName, Format FROM Report WHERE FolderName IN (<folders>) ORDER BY Name`. Folder names come from config and are escaped with single quotes doubled. It then describes each Report, at most 4 at a time.
  - `describeReportRaw(cfg, ctx, id): Promise<any>`. It calls `sf api request rest /services/data/${v}/analytics/reports/${id}/describe` with `raw: true`, and is cached.
  - `describeReport(cfg, ctx, id): Promise<ReportInfo>` maps the raw describe.
  - `isAllowedReport(cfg, ctx, id): Promise<boolean>`
  - The cache is a per-`userId` Map with a TTL of 300 s; `clearReportCache(userId?)` is used by tests.

Fixtures: the summary fixture is the sandbox describe of "Revenue per Detail Service", trimmed to `reportMetadata` and `reportExtendedMetadata` (metadata only: no rows). The matrix fixture is synthetic.

- [ ] **Step 1: Write failing tests** (with a fake `runSf`):
  - From the summary fixture: `format 'SUMMARY'`, `supported true`, and groupings `[{field:'OrderItem.Product2.Name', level:0, axis:'down', ...}]`.
  - Aggregates include `s!OrderItem.vlocity_cmt__EffectiveRecurringTotal__c` with a label from `reportExtendedMetadata.aggregateColumnInfo`.
  - `dateFilter.column === 'Quote.Opportunity.CloseDate'` and `defaultLiteral === 'THIS_FISCAL_QUARTER'`.
  - An aggregate key starting `u!` gets `uniqueCount: true`.
  - `MULTI_BLOCK` and `TABULAR` give `supported: false`.
  - The SOQL for the folder `O'Brien` contains `'O''Brien'`.
  - A second `listReports` call within 300 s makes no `runSf` calls. After 301 s (fake timers) it calls again.
- [ ] **Step 2:** Run `pnpm test src/server/sf/reports.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: list and describe chatbot-folder reports`.

### Task 6: `runReport`: request body and factMap shaping

**Files:**
- Create: `src/server/sf/runReport.ts`
- Test: `src/server/sf/runReport.test.ts` (synthetic factMap fixtures in the test file, no real data)

**Interfaces:**
- Consumes: `describeReportRaw`, `describeReport`, `runSf`, `isAllowedReport`.
- Produces:
  - `buildRunBody(describe: any, info: ReportInfo, range?: DateRange, filters?: ExtraFilter[]): object`. It returns `{ reportMetadata: {...describe.reportMetadata, standardDateFilter, reportFilters, reportBooleanFilter} }`.
  - `shapeFactMap(run: any, info: ReportInfo, fetchedAt: string): GroupedResult`
  - `runReport(cfg, ctx, id, range?, filters?): Promise<GroupedResult>`. It calls `sf api request rest /services/data/${v}/analytics/reports/${id}?includeDetails=false --method POST --body @<file>` with `raw: true`. The body is written to a temp file in the user's sf home and deleted afterwards. The `@` prefix is required for a file body.

Rules:
- **Date override:** `{literal}` sets `durationValue` to the literal, and `startDate` and `endDate` to null. `{start,end}` sets `durationValue: 'CUSTOM'`. If `info.dateFilter` is null, a requested range throws `INVALID_TOOL_INPUT`.
- **Filters:** existing `reportFilters` are kept in order, and new ones are appended as `{column, operator, value}`. If `reportBooleanFilter` is non-empty, the new value is `(${old}) AND n1 AND n2…`, where n is the 1-based index of each new filter.
- **Shaping a SUMMARY report:** walk `groupingsDown.groupings` recursively. A leaf key `k` reads `factMap[k + '!T'].aggregates[i].value`, mapped onto `info.aggregates[i].key`. Non-leaf groups go into `subtotals`. `grandTotal` comes from `factMap['T!T']`.
- **Shaping a MATRIX report:** each pair of a down leaf `d` and an across leaf `a` becomes a row with groups `[...downPath, ...acrossPath]`, read from `factMap[d + '!' + a]`.
- **Effective filters:** `effective.filters` are human-readable labels from `reportExtendedMetadata` columns plus operator and value, for both the Report's own filters and the added ones.
- **Errors:** an id not allowed throws `NO_ACCESS`. A Salesforce 403, 404 or `INSUFFICIENT_ACCESS` throws `NO_ACCESS` (Review Focus 5). Zero leaf rows throws `NO_DATA`.

- [ ] **Step 1: Write failing tests:**
  - With `{literal:'LAST_FISCAL_QUARTER'}`, `standardDateFilter.durationValue` is `'LAST_FISCAL_QUARTER'` and `column` is unchanged.
  - The three original filters stay at indexes 0–2, and the new filter is at index 3.
  - With `reportBooleanFilter: '1 AND (2 OR 3)'` and one added filter, the result is `'(1 AND (2 OR 3)) AND 4'` (Review Focus 1). With an empty boolean filter it stays empty.
  - A two-level summary fixture (Service → Detail Service, 2×2) gives 4 rows, 2 subtotals and `grandTotal['s!CDF1'] === 300`.
  - A 2×2 matrix fixture gives 4 rows, each with 2 groups.
  - A fixture with no groupings throws `NO_DATA`.
  - `runSf` rejecting with an `{errorCode:'INSUFFICIENT_ACCESS'}` payload throws `NO_ACCESS`. A disallowed id throws `NO_ACCESS` without calling run.
- [ ] **Step 2:** Run `pnpm test src/server/sf/runReport.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: run reports with period/filter overrides and shape grouped totals`.

### Task 7: Tool definitions and validated dispatch

**Files:**
- Create: `src/server/tools/tools.ts`
- Test: `src/server/tools/tools.test.ts`

**Interfaces:**
- Consumes: Tasks 5 and 6.
- Produces:
  - `TOOL_DEFS: ToolDef[]` (`{ name, description, inputSchema }`, JSON Schema) for `list_reports`, `describe_report`, `run_report` and `final_answer` (schema in Task 9).
  - `dispatchTool(cfg, ctx, name: string, input: unknown): Promise<ToolOutput>`, where `ToolOutput = { ok: true; data: unknown } | { ok: false; code: ErrorCode; message: string }`.

Validation in `dispatchTool`, using zod:
- `report_id` must be in `listReports`.
- `date_range.literal` must be in `DateLiteral`, and custom dates must be ISO with start ≤ end.
- Each filter `field` must be in that Report's `filterableFields`, and `operator` must be in `FilterOp`.
- `value` is at most 255 characters.

Output shapes:
- `list_reports` output keeps only `id, name, description, groupings, aggregates, dateFilter, supported`.
- `run_report` output is the `GroupedResult` with no change.
- Errors become `{ok:false}` and never throw, so the LLM can recover.

- [ ] **Step 1: Write failing tests:**
  - An unknown `report_id` gives `{ok:false, code:'NO_ACCESS'}` and does not call run.
  - `literal: 'NEXT_CENTURY'` gives `INVALID_TOOL_INPUT`.
  - A filter on a field not in `filterableFields` gives `INVALID_TOOL_INPUT`.
  - A valid call passes exactly `(id, {literal}, [filter])` to `runReport`.
  - An unknown tool name gives `INVALID_TOOL_INPUT`.
- [ ] **Step 2:** Run `pnpm test src/server/tools`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: validated report tools for the LLM`.

### Task 8: Provider-neutral LLM adapters

**Files:**
- Create: `src/server/llm/types.ts`, `src/server/llm/openaiCompat.ts`, `src/server/llm/anthropic.ts`, `src/server/llm/index.ts`
- Test: `src/server/llm/llm.test.ts`

**Interfaces:**
- Produces:
```ts
export type LlmMessage =
  | { role: 'system' | 'user' | 'assistant'; content: string }
  | { role: 'assistant'; toolCalls: { id: string; name: string; input: unknown }[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };
export type LlmTurn = { text: string | null; toolCalls: { id: string; name: string; input: unknown }[] };
export interface LlmProvider { complete(messages: LlmMessage[], tools: ToolDef[]): Promise<LlmTurn>; }
export function getProvider(cfg: Config, deps?: { openai?: any; anthropic?: any }): LlmProvider;
```
- `deepseek` uses the OpenAI adapter with `baseURL: 'https://api.deepseek.com'`. The model comes from `cfg.llmModel`. Temperature is 0.

- [ ] **Step 1: Write failing tests** (with fake SDK clients that record requests):
  - **OpenAI adapter:** the request has `tools[].type === 'function'` and the input schema as `parameters`. A response with `tool_calls[0].function.arguments: '{"report_id":"x"}'` gives a `toolCalls[0].input` that deep-equals `{report_id:'x'}`. A tool message maps to `{role:'tool', tool_call_id}`.
  - **Anthropic adapter:** the system message goes in the top-level `system` field. Tools use `input_schema`. A `tool_use` block maps to a toolCall. A `tool` message maps to a user `tool_result` block.
  - `getProvider` with `deepseek` constructs the OpenAI client with the DeepSeek `baseURL`.
  - An SDK error throws `AppError('LLM_ERROR')`.
- [ ] **Step 2:** Run `pnpm test src/server/llm`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: OpenAI/DeepSeek and Claude adapters behind one interface`.

### Task 9: Answer composer (numbers from code, chart validation)

**Files:**
- Create: `src/server/answer/compose.ts`
- Test: `src/server/answer/compose.test.ts`

**Interfaces:**
- Consumes: `GroupedResult`, `ReportInfo`.
- Produces:
```ts
// What the LLM submits via the final_answer tool:
export type FinalAnswerInput = {
  report_id: string;
  text: string;   // may contain {{total:<aggKey>}}, {{value:<aggKey>:<groupValue>}}, {{share:<aggKey>:<groupValue>}}
  headline_aggregate: string;
  chart: { type: 'bar' | 'line' | 'pie' | 'table'; group_level: number; aggregates: string[]; sort: 'desc' | 'asc' | 'report'; top_n?: number } | null;
};
export type Answer = {
  text: string;
  headline: { label: string; value: number | null; formatted: string };
  chart: { type: 'bar' | 'line' | 'pie'; categories: string[]; series: { key: string; name: string; data: (number | null)[] }[]; unit: 'currency' | 'number' } | null;
  table: { columns: string[]; rows: (string | number | null)[][] };
  source: { reportId: string; reportName: string; url: string; period: string; filters: string[]; fetchedAt: string };
  followUps: { label: string; question: string }[];
  notes: ('chart_fallback' | 'text_fallback')[];
};
export function composeAnswer(input: FinalAnswerInput, result: GroupedResult, info: ReportInfo, locale: 'en' | 'id', currency: string): Answer;
export function formatValue(v: number | null, dataType: string, locale: 'en' | 'id', currency: string): string;
```

Rules:
- **Grouping level:** `group_level` selects rows at that grouping depth. That is leaf rows when it equals the deepest level, otherwise `subtotals` at that depth, so values always come from Salesforce.
- **Sorting and top-N:** sorting and `top_n` are applied in code. Share = value / `grandTotal[agg]`, rounded to 1 decimal place, and is refused for `uniqueCount` aggregates.
- **Chart validation** fails, setting `chart: null` and `notes: ['chart_fallback']` (the table is still shown), when any of these is true:
  - the type is not allowed;
  - an aggregate key is not in `info.aggregates`;
  - `group_level` is out of range;
  - `pie` has more than one aggregate, or any negative value, or more than 8 slices;
  - `line` is used with a non-date grouping.
- **Text validation:** first replace placeholders with formatted values. Then strip the placeholder output, period words (`Q1–Q4`, `FY\d{2,4}`, 4-digit years) and Report names. If any digit sequence remains, or a placeholder is unknown, replace the text with the localized template `"Here are the results from {report} for {period}."` / `"Berikut hasil dari {report} untuk {period}."` and add `notes: ['text_fallback']` (Review Focus 2).
- **Follow-ups** are made in code, at most 3:
  - "Same, previous period" if `info.dateFilter`;
  - "Drill into <next grouping label>" if `group_level` < the deepest level;
  - "Show as table" if there is a chart.
  - Labels are localized, and `question` is a sentence in the locale.
- **Number format:** `formatValue` uses `Intl.NumberFormat(locale==='id'?'id-ID':'en-US', {notation:'compact', maximumFractionDigits:1})`, with the currency prefix `Rp` for currency data types.

- [ ] **Step 1: Write failing tests** (with a synthetic result: Connectivity 5.9e9, Cloud 2.6e9, total 8.5e9):
  - `{{share:s!CDF1:Connectivity}}` renders `69.4%`, and `{{total:s!CDF1}}` renders `Rp 8.5B` (en) and `Rp 8,5 M` (id).
  - The text `"Revenue is 9 billion"` gives `notes` containing `text_fallback` and the template text.
  - `"Revenue rose in Q4 FY26"` is kept.
  - `top_n: 1` with `sort:'desc'` gives categories `['Connectivity']`.
  - `share` on a `u!` aggregate gives `text_fallback`.
  - `pie` with two aggregates gives `chart === null`, `notes` containing `chart_fallback`, and `table.rows.length === 2`.
  - `group_level: 0` on the two-level fixture reads `subtotals`, not summed leaves.
  - Follow-ups include "Same, previous period" and do not include a drill when already at the deepest level.
  - `source.period` and `source.filters` come from `result.effective`.
- [ ] **Step 2:** Run `pnpm test src/server/answer`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: answer composer with code-filled figures and chart validation`.

### Task 10: Orchestrator and `/api/chat` stream

**Files:**
- Create: `src/server/orchestrator.ts`, `src/server/log.ts`, `src/app/api/chat/route.ts`
- Test: `src/server/orchestrator.test.ts`

**Interfaces:**
- Consumes: `LlmProvider`, `dispatchTool`, `composeAnswer`, `getUserCtx`, `withRefresh`.
- Produces:
```ts
export type ChatEvent =
  | { type: 'step'; step: 'finding' | 'running'; reportName?: string; period?: string }
  | { type: 'answer'; answer: Answer }
  | { type: 'error'; code: ErrorCode; closest?: string[] };
export async function* answerQuestion(deps: { cfg: Config; ctx: UserCtx; llm: LlmProvider; dispatch: typeof dispatchTool; locale: 'en' | 'id' }, question: string): AsyncGenerator<ChatEvent>;
```
- **System prompt** (in `orchestrator.ts`) states:
  - answer only from tools;
  - call `list_reports` first;
  - if no Report fits, call `final_answer` with `report_id: "NONE"`;
  - never write digits, only placeholders;
  - reply in `{locale}`;
  - business terms come from Report descriptions.
- **Loop:** at most 6 LLM turns. The tool results are sent back as JSON strings.
- **Events:** emit `step:'finding'` before the first call and `step:'running'` when `run_report` is called, with the Report name and period. The answer requires a successful `run_report` for the same `report_id` in this turn; otherwise emit `error NO_MATCH` with `closest` (the top 3 Report names from `list_reports` by the LLM's order, or the first 3).
- **Route:** POST `{question: string (1–500 chars), locale}`. It returns `application/x-ndjson`, one `ChatEvent` per line. A missing session gives 401 `{code:'SESSION_EXPIRED'}`.
- **Log:** `log.info({event:'chat', userHash, question, reportId, filters, ms, code})` as JSON lines to stdout. A test asserts no `rows` and no `accessToken` keys.

- [ ] **Step 1: Write failing tests** (with a scripted fake LLM and fake dispatch):
  - **Happy path:** list → run → final gives events `[step finding, step running(reportName), answer]`.
  - `final_answer` with `report_id:"NONE"` gives an `error NO_MATCH` with `closest` of length ≤ 3.
  - `final_answer` for a report that was never run gives `NO_MATCH`.
  - 7 tool turns without a final answer gives `LLM_ERROR`.
  - A dispatch `{ok:false, code:'NO_ACCESS'}` followed by a final answer with no run gives `error NO_ACCESS`.
  - Logger spy output never contains the key `rows` or the access token string.
- [ ] **Step 2:** Run `pnpm test src/server/orchestrator.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the orchestrator, the logger and the route. The route wraps the whole run in `withRefresh`.
- [ ] **Step 4:** Run `pnpm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: tool-calling orchestrator and streaming chat endpoint`.

### Task 11: UI shell: glass design, i18n, sign-in, sidebar

**Files:**
- Create: `src/styles/tokens.css`, `src/styles/glass.css` (copied from `~/Supriyadi/Projects/jasmin/cpass-portal/frontend/src/styles/`, with the back-office rules removed and a header naming the source and date), `src/app/globals.css`, `src/i18n/{routing,request}.ts`, `src/middleware.ts` (next-intl), `messages/en.json`, `messages/id.json`, `src/app/[locale]/login/page.tsx`, `src/app/[locale]/(app)/layout.tsx`, `src/components/shell/Sidebar.tsx`, `src/components/shell/TopBar.tsx`, `src/app/api/reports/route.ts`
- Test: `src/components/shell/shell.test.tsx`, `messages/messages.test.ts`

**Interfaces:**
- Consumes: `/api/reports` → `{ reports: { id, name, description }[] }`, from `listReports` (401 if signed out); `/api/auth/*`.
- Produces:
  - `Sidebar` props: `{ recent: string[]; reports: {id,name,description}[]; onAsk(q: string): void; onNew(): void; user: {displayName: string} }`
  - `TopBar` props: `{ title: string }` (holds the EN/ID switch and the theme toggle with `data-theme`).

Layout A follows the approved mockup `.superpowers/brainstorm/*/content/layout-v2-cpaas.html`:
- `.app-glass.shell` with the `.g-ambient` blobs, a 252px glass sidebar and a brand mark;
- the "Leadership" tag, a yellow "New question" button, and the Recent and "Reports I can answer from" sections (each with ⓘ showing the description; clicking puts a starter question in the box);
- the user footer "Signed in with Salesforce" and logout.

The login page is a glass card with one yellow button linking to `/api/auth/login`. On screens under 900px the sidebar becomes a drawer.

- [ ] **Step 1: Write failing tests:**
  - `en.json` and `id.json` have identical key sets (recursive).
  - `Sidebar` renders each report name. Clicking a report calls `onAsk` with a string containing the report name. Clicking ⓘ shows the description.
  - The login page renders a link with `href="/api/auth/login"`.
  - `grep -RE "#[0-9a-fA-F]{3,8}\b" src/components` returns nothing (enforced in the test with `fs`).
- [ ] **Step 2:** Run `pnpm test src/components messages`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `pnpm test`. Expected: PASS. Then run `pnpm dev`, open `/en/login` and `/id/login`, and check the glass look matches the mockup.
- [ ] **Step 5:** Commit: `feat: glass UI shell, EN/ID, sign-in page and sidebar`.

### Task 12: Chat screen: answer card, ApexCharts, states

**Files:**
- Create: `src/lib/chatClient.ts`, `src/app/[locale]/(app)/page.tsx`, `src/components/chat/{AskBox,ProgressSteps,AnswerCard,ChartView,ResultTable,SourceFooter,FollowUpChips,ErrorNotice}.tsx`
- Test: `src/components/chat/chat.test.tsx`, `src/lib/chatClient.test.ts`

**Interfaces:**
- Consumes: `ChatEvent` and `Answer` types (import from `src/server/orchestrator` and `src/server/answer/compose` as `import type` only).
- Produces:
  - `askQuestion(question: string, locale: 'en'|'id', onEvent: (e: ChatEvent) => void, fetchFn = fetch): Promise<void>`. It reads the NDJSON stream. A 401 calls `onEvent({type:'error', code:'SESSION_EXPIRED'})`.
  - `getRecent(): string[]` and `pushRecent(q: string): void`. These use localStorage key `cb_recent`, keep at most 10 items with the newest first, and store questions only.

Components:
- **ChartView:** `react-apexcharts` loaded via `next/dynamic` with `{ssr:false}`. Series colours come from `--soca-chart-s1…s5`, read with `getComputedStyle`. Axis labels and tooltips use `formatValue`. The legend is always on.
- **AnswerCard:** a caption, headline (28px), text, Chart/Table toggle, PNG download (`chart.dataURI()`), CSV download (built from `answer.table`, totals only), SourceFooter (Report link opens in a new tab, plus period, filters and fetched time) and FollowUpChips.
- **ProgressSteps:** shows ✓ "Found report" and ✓ "Ran *{reportName}* · {period}".
- **ErrorNotice:** one localized message per `ErrorCode`.
  - `NO_MATCH` lists `closest` with a link to the sidebar's Reports.
  - `NO_ACCESS` says to ask the Salesforce admin for access to the folder named in config.
  - `SESSION_EXPIRED` shows a sign-in button.
  - `NO_DATA` suggests a wider period.
  - A `chart_fallback` note shows a small "Chart unavailable — showing table" line.

- [ ] **Step 1: Write failing tests:**
  - `askQuestion` with a fake streamed body of 3 NDJSON lines (one split across chunks) calls `onEvent` 3 times in order.
  - `pushRecent` keeps 10 items and removes duplicates.
  - `AnswerCard` with a fixture `Answer` shows the headline `formatted`, a Report link with `href === source.url` and `target="_blank"`, and every follow-up label. Clicking a chip calls `onAsk(question)`.
  - With `chart: null` and `notes:['chart_fallback']`, the table is shown along with the fallback note.
  - The CSV download content's header equals `table.columns`.
  - `ErrorNotice` for each `ErrorCode` renders a non-empty localized string in `en` and `id`.
- [ ] **Step 2:** Run `pnpm test src/components/chat src/lib`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `pnpm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: chat screen with answer card, ApexCharts and error states`.

### Task 13: Sandbox setup, LLM test set, end-to-end check

**Files:**
- Create: `docs/SETUP-SANDBOX.md`, `evals/leadership-questions.json`, `scripts/eval-llm.ts`
- Test: the eval script itself; manual end-to-end against the sandbox

**Interfaces:**
- Consumes: `answerQuestion`, `getProvider`.
- Produces: `pnpm eval [--provider openai|anthropic|deepseek]`, which prints accuracy per question and in total.

- [ ] **Step 1:** Write `docs/SETUP-SANDBOX.md` for the Salesforce admin, covering:
  - create an External Client App or Connected App in the sandbox, with callback `http://localhost:3000/api/auth/callback`, scopes `api refresh_token`, and PKCE required;
  - create the folder "AI Chatbot – Leadership", share it with the pilot users, and save the 5 Reports (Revenue per Service, Revenue per Detail Service, Potential Revenue per Order Date, Status Order Count, Revenue by Product) into it;
  - make sure the pilot users have "API Enabled";
  - fill `.env` from `.env.example`;
  - the security check before choosing `deepseek`.
- [ ] **Step 2:** Write `evals/leadership-questions.json` with 15 questions (8 EN, 7 ID). Each entry is `{question, expectReport, expectLiteral?, expectNoMatch?}`. Include at least these:
  - "Revenue per service this quarter" → Revenue per Service, `THIS_FISCAL_QUARTER`.
  - "Jumlah order per status kuartal lalu" → Status Order Count, `LAST_FISCAL_QUARTER`.
  - "Which product sold most YTD?" → Revenue by Product, `THIS_FISCAL_YEAR`.
  - "How many support cases are open?" → `expectNoMatch`.
- [ ] **Step 3:** Implement `scripts/eval-llm.ts`. It runs `answerQuestion` with the real provider and real tools against the sandbox, using the session of a signed-in pilot user via `SF_IT_TOKEN_A`. It scores the chosen Report and literal from the tool calls, and exits non-zero below 80%.
- [ ] **Step 4:** Run `pnpm eval --provider <configured>`. Expected: ≥ 80% correct. Record the result per provider in `docs/SETUP-SANDBOX.md`.
- [ ] **Step 5: Manual end-to-end:** run `pnpm dev`, sign in as a pilot user, ask the first 3 eval questions, then open each footer link. The headline and each bar must equal the totals shown in Salesforce for the same period. Record the screenshots and the match result in `docs/SETUP-SANDBOX.md`.
- [ ] **Step 6:** Commit: `docs: sandbox setup, LLM test set and end-to-end results`.
