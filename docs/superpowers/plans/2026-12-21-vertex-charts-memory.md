# Vertex Gemini, Agent Charts, Record Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a "Gemini (Vertex)" model option signed in with a service account, charts on agent (record) answers built only from loaded rows, and record identifiers in chat memory for follow-ups.

**Architecture:** Vertex reuses the OpenAI-compatible provider with an async API-key setter that returns a cached Google access token (JWT signed with Node `crypto`). Record charts are a new optional `record_chart` in `final_answer`, turned into the existing `Answer.chart` shape by compose. Memory adds an identifier column index to each `Answer.records` entry, read by `toContext`/`contextMessage`.

**Tech Stack:** Next.js 16 (read `node_modules/next/dist/docs/` before touching routes), React 19, zod 4, openai SDK (supports `apiKey: () => Promise<string>`), Vitest, next-intl.

**Spec:** `docs/superpowers/specs/2026-12-21-vertex-charts-memory-design.md`

## Global Constraints

- Never log, return, or render the service-account JSON, its private key, an access token, question text, SOQL or record values. Logs carry codes and counts only.
- Secrets are sealed with `seal`/`open` from `src/server/crypto.ts` in `DATA_DIR/settings/llm.json`; the UI shows only a 4-character hint.
- Vertex defaults: region `global`, model `gemini-2.5-flash`. Host `aiplatform.googleapis.com` for `global`, else `{region}-aiplatform.googleapis.com`. Path `/v1/projects/{project}/locations/{region}/endpoints/openapi`. Model sent as `google/{model}`. Scope `https://www.googleapis.com/auth/cloud-platform`. Token URL `https://oauth2.googleapis.com/token`. Refresh 5 minutes before expiry.
- Service-account JSON: ≤ 10,000 characters; `type === 'service_account'`; `project_id`, `client_email`, `private_key`, `private_key_id` present. Region matches `^(global|[a-z]+-[a-z]+\d+)$`.
- Record chart: only values present in the table; no grouping, counting or summing; top N by value, default 10, max 20; types `bar` | `pie`; a Report chart wins over a record chart.
- Memory: at most 10 identifiers per table; identifier column = first column whose field is `Name`, ends in `Number`, or is `OrderReferenceNumber`, else column 0.
- The agent (`agent/`) is unchanged.
- Every user-visible string in EN and ID (`messages/en.json`, `messages/id.json`).
- Run `pnpm vitest run` and `pnpm tsc --noEmit` before each commit. Commits end with the session's attribution trailer.

## Review Focus

1. A service-account JSON pasted with surrounding whitespace or as a file with a BOM: should still parse (trim and strip BOM before `JSON.parse`).
2. Saving only the model or region of a Vertex card must keep the saved service account (blank box = keep), as the API-key rule does today.
3. Token fetch fails (bad key, clock skew, network): the chat shows the normal LLM error, the log has `failure.status` or `failure.net`, never the token response body.
4. A record chart whose value column has a mix of numbers and text or all nulls: no chart, table still shown.
5. An old stored chat (records without `idColumn`, no notes) must load and give context without errors.

---

### Task 1: Vertex provider (server)

**Files:**
- Modify: `src/lib/providers.ts`
- Create: `src/server/llm/vertex.ts`, `src/server/llm/vertex.test.ts`
- Modify: `src/server/llm/index.ts`

**Interfaces:**
- Produces: `ProviderId` gains `'vertex'` (label `'Gemini (Vertex)'`, appended last in `PROVIDER_IDS`). `LlmSelection` gains `region?: string`. `isCompleteSelection` for `vertex` requires `model`, `apiKey` (the JSON) and a valid `region`.
- Produces in `vertex.ts`:
  - `type ServiceAccount = { project_id: string; client_email: string; private_key: string; private_key_id: string }`
  - `parseServiceAccount(raw: string): ServiceAccount` — throws `Error('SA_INVALID:<field>')` naming the first missing/bad field (`json`, `type`, `project_id`, `client_email`, `private_key`, `private_key_id`, `size`); never includes values.
  - `vertexBaseUrl(project: string, region: string): string`
  - `createTokenSource(sa: ServiceAccount, deps?: { fetch?: typeof fetch; now?: () => number }): () => Promise<string>` — caches per instance; refreshes when less than 5 minutes left; concurrent callers share one in-flight request.
  - `const REGION_RE = /^(global|[a-z]+-[a-z]+\d+)$/`
- `getProvider` for `vertex`: `new OpenAI({ apiKey: tokenSource, baseURL: vertexBaseUrl(...), timeout, maxRetries })` and `createOpenAiCompatProvider(client, 'google/' + model)`. Token sources are memoised per `client_email + private_key_id` in a module map (max 10 entries).

- [ ] **Step 1: Write failing tests** in `vertex.test.ts`:
  - `parseServiceAccount` accepts a valid JSON with leading/trailing whitespace and a BOM; rejects missing `private_key` with message `SA_INVALID:private_key`; rejects `type: 'authorized_user'` with `SA_INVALID:type`; rejects 10,001 chars with `SA_INVALID:size`; error messages never contain the private key text.
  - `vertexBaseUrl('p1','global')` → `https://aiplatform.googleapis.com/v1/projects/p1/locations/global/endpoints/openapi`; `vertexBaseUrl('p1','asia-southeast2')` → `https://asia-southeast2-aiplatform.googleapis.com/v1/projects/p1/locations/asia-southeast2/endpoints/openapi`.
  - `createTokenSource` with a fake fetch: posts form `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` and an `assertion` whose header is `{"alg":"RS256","typ":"JWT","kid":<private_key_id>}` and claims `iss`=`client_email`, `scope`=cloud-platform, `aud`=token URL, `exp`=`iat+3600`; verify the signature with the test key's public key (generate an RSA key pair in the test with `crypto.generateKeyPairSync`). Second call within the hour makes no fetch; a call when 4 minutes remain fetches again; two concurrent calls make one fetch; a non-200 response throws an error with numeric `status` and no body text.
  - `isCompleteSelection({provider:'vertex', model:'m', apiKey:'{..}', region:'global'})` true; with `region:'Asia'` false.
  - `getProvider` for vertex passes `baseURL` from `vertexBaseUrl` and model `google/gemini-2.5-flash` (inject a fake OpenAI ctor as existing tests do).
- [ ] **Step 2: Run** `pnpm vitest run src/server/llm/vertex.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement** `vertex.ts` (JWT: base64url header.claims, `crypto.sign('RSA-SHA256', data, private_key)`), the providers changes and the `getProvider` branch.
- [ ] **Step 4: Run** the test file, then the full suite and `tsc` — expect PASS.
- [ ] **Step 5: Commit** `feat(llm): Gemini on Vertex AI with a service account`.

### Task 2: Vertex settings storage, admin route and settings card

**Files:**
- Modify: `src/server/llm/settings.ts`, `src/app/api/admin/llm/route.ts`, `src/components/settings/LlmSettings.tsx`, `messages/en.json`, `messages/id.json`
- Test: `src/server/llm/settings.test.ts` (existing), `src/app/api/admin/llm/admin-llm.test.ts`, `src/components/settings/settings.test.tsx`

**Interfaces:**
- Consumes: `parseServiceAccount`, `REGION_RE` (Task 1).
- `StoredProvider` and `ProviderView` gain `region?: string`. `UpdateInput` gains `region?: string`. For `vertex`: `apiKey` holds the JSON; on save it must pass `parseServiceAccount` (else throw `Error('SA_INVALID:<field>')`); `keyLast4` = last 4 of `private_key_id`. `toSelection` sets `region` (default `'global'` when absent). `region` only accepted for `vertex`.
- Route: `apiKey` max 10,000 when `provider === 'vertex'`, else 500 as today; `region` optional string matching `REGION_RE`, only for vertex; `SA_INVALID:<field>` → `400 { code: 'SA_INVALID', field }`.
- Card for `vertex`: a `<textarea>` (rows 4, `autoComplete="off"`, `spellCheck={false}`) plus a file input (`accept="application/json,.json"`) that reads the file text into the textarea; a Region input (placeholder `global`, hint about `asia-southeast2`); model placeholder `gemini-2.5-flash`. Saved state shows "Service account saved (…<last4>)". Error `SA_INVALID` shows `settings.saInvalid` with the field name.
- New i18n keys under `settings`: `serviceAccount`, `serviceAccountFile`, `serviceAccountSaved` (`{last4}`), `region`, `regionHint`, `saInvalid` (`{field}`), `vertexRoleHint` ("The service account needs the Vertex AI User role.").

- [ ] **Step 1: Write failing tests:** settings save with a valid JSON seals it and the stored file contains no `private_key` text; `keyLast4` equals last 4 of `private_key_id`; saving model only keeps `keySealed`; invalid JSON throws `SA_INVALID:private_key`; `resolveEffectiveSelection` returns `region: 'global'` when none stored. Route: 10,000-char limit for vertex, 500 for openai; `region` on a non-vertex provider → 400; `SA_INVALID` body has `field` and no JSON text. UI: vertex card renders textarea, file input and region field; choosing a file fills the textarea; other cards unchanged.
- [ ] **Step 2: Run** those test files — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full suite and `tsc` — expect PASS.
- [ ] **Step 5: Commit** `feat(settings): Vertex service account, region and model on the settings page`.

### Task 3: Record charts on agent answers

**Files:**
- Modify: `src/server/answer/compose.ts`, `src/server/tools/tools.ts`, `src/server/orchestrator.ts` (prompt text only), `src/components/chat/AnswerCard.tsx`, `messages/en.json`, `messages/id.json`
- Test: `src/server/answer/compose.test.ts`, `src/components/chat/chat.test.tsx`, `src/server/orchestrator.test.ts`

**Interfaces:**
- `FinalAnswerInput` and `finalAnswerSchema` gain optional `record_chart: { ref: string; label_column: string; value_column: string; type: 'bar' | 'pie'; top_n?: number (1..20) }`. `final_answer`'s JSON schema in `TOOL_DEFS` gains the same optional property (description: "Optional chart of one record table: one bar per row, from a label column and a number column, never totals").
- New `buildRecordChart(req, lookups): { chart: Answer['chart']; rows: number } | null` in compose: find lookup by ref (case-insensitive like `norm`); match columns by label (case-insensitive, trimmed); keep rows whose value cell is a finite number; return null if any non-empty value cell is not a number, if fewer than 1 numeric row, or a column is missing; sort desc by value, take `top_n ?? 10` (max 20); categories = label cell as string (empty → `—`); one series `{ key: value_column field, name: value column label, data }`; `unit: 'currency'` when the column type is `currency`, else `'number'`; `type` from req.
- `Answer` gains `chartFrom?: { records: number }` (rows charted). `composeAnswer` uses the record chart only when the Report chart is null; `composeRecordAnswer` uses it when given. Invalid record chart → no chart, no note (records still shown).
- AnswerCard: when `answer.chartFrom` is set, render `ChartView` above the record tables with a caption `chat.answer.chartFromRecords` ("From the {count} records shown" / "Dari {count} record yang ditampilkan"); the chart/table toggle stays only for Report answers.
- Prompt (agent section of `buildSystemPrompt`): "To compare records by one number (amount, value, days), you may add record_chart with a label column and a number column from one ask_salesforce table. Never use it for totals or counts."

- [ ] **Step 1: Write failing tests:** valid chart (3 rows, amounts) → bar with categories in desc order and `chartFrom.records === 3`; `top_n: 2` keeps 2; 25 rows with no top_n keeps 10; mixed text/number value column → no chart; missing column → no chart; unknown ref → no chart; currency column → `unit: 'currency'`; Report chart present + record chart → Report chart kept, no `chartFrom`; schema rejects `top_n: 21` and `type: 'line'`. AnswerCard shows the caption and chart for a records answer with `chartFrom`. Orchestrator: a records-only final_answer with a valid record_chart yields an answer with a chart.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full suite and `tsc` — expect PASS.
- [ ] **Step 5: Commit** `feat(chat): charts on agent answers from the loaded rows`.

### Task 4: Record identifiers in chat memory

**Files:**
- Modify: `src/server/answer/compose.ts` (`buildRecords`), `src/server/history/store.ts` (`toContext`), `src/server/orchestrator.ts` (`ContextTurn`, `contextMessage`, prompt text)
- Test: `src/server/answer/compose.test.ts`, `src/server/history/store.test.ts`, `src/server/orchestrator.test.ts`

**Interfaces:**
- `Answer['records'][number]` gains `idColumn?: number`, set by `buildRecords` from the lookup's column fields with the rule in Global Constraints.
- `ContextTurn` gains `records?: { title: string; ids: string[] }[]` and `notes?: string[]`. `toContext` fills `records` from `answer.records` (ids = first 10 rows' cell at `idColumn ?? 0`, stringified, non-empty, each cut to 80 chars) and `notes` from `answer.recordNotes`.
- `contextMessage` adds per turn, after `Lookups:`: `   Records: <title>: <id1>, <id2>, ...` (one line per table) and `   Record notes: <note>` (each note via `oneLine(note, 400)`), only when present.
- Prompt (agent section): "When the user refers to a record from earlier in this chat (the second one, that order), put its identifier from the context into your ask_salesforce question."

- [ ] **Step 1: Write failing tests:** `buildRecords` picks `OrderNumber` column index over column 0; falls back to 0 when no match; `toContext` caps ids at 10 and skips empty cells; an old turn without `idColumn` uses column 0; old turn without records/notes → no `records`/`notes` keys; `contextMessage` renders the Records and Record notes lines and omits them when absent.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full suite and `tsc` — expect PASS.
- [ ] **Step 5: Commit** `feat(chat): remember record identifiers for follow-up questions`.

### Task 5: Deploy and live check

- [ ] **Step 1:** Fast-forward `main`, push, deploy with the usual method (archive in 150 KB pieces, sha256 check, `pnpm install --frozen-lockfile && pnpm build` as sfchatbot, restart `sf-chatbot` and `sf-agent`). Check: both services active, `/en/login` 200, agent healthz 200.
- [ ] **Step 2:** User uploads the service-account JSON on the settings page (Gemini (Vertex) card), presses Test. Read the log: `llm_settings` event shows provider `vertex`, no secret.
- [ ] **Step 3:** User asks one Report question and one record question with Vertex active, and one record question that suits a chart ("top quotes by amount for customer X"), then a follow-up ("latest update on the second one"). Read the chat log lines (codes, counts, `failure` if any).
