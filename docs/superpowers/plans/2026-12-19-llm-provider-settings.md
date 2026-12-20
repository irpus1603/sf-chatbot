# Admin-selected LLM Provider Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** an admin picks the AI provider and model (OpenAI, Claude, Gemini, DeepSeek, Custom OpenAI-format) on a Settings page. Everyone uses that choice, and keys are stored encrypted on the server.

**Architecture:**
- A provider registry builds an `LlmProvider` from an `LlmSelection`.
- A settings store (`DATA_DIR/settings/llm.json`, keys sealed) plus the `.env` fallback produce the effective selection on each chat request.
- Admin-only Route Handlers read and write the settings.
- A Settings page in the `(app)` group renders them, and the chat route attaches the model label to answers.

**Tech Stack:** Next.js 16.5 App Router, React 19, next-intl 4, zod 4, openai SDK and @anthropic-ai/sdk, Vitest, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-19-llm-provider-settings-design.md`

## Global Constraints

- Provider ids, exactly: `openai`, `anthropic`, `gemini`, `deepseek`, `custom`. The UI order is OpenAI, Claude, Gemini, DeepSeek, Custom.
- Gemini base URL: `https://generativelanguage.googleapis.com/v1beta/openai/`. DeepSeek base URL: `https://api.deepseek.com`.
- `custom` needs a base URL (http or https); its key is optional. An empty key is sent as `none`. Base URL is accepted only for `custom`.
- A saved API key is never returned by any API, never logged, never put in an error. Only `keyLast4` is exposed.
- Settings file: `DATA_DIR/settings/llm.json`. Folder mode 700, file mode 600. Atomic write (temporary file, then rename). Keys sealed with `seal`/`open` from `src/server/crypto.ts` and `cfg.tokenKey`.
- Effective selection order: the settings file's active provider, if complete; then `.env` `LLM_PROVIDER`/`LLM_MODEL`/`LLM_API_KEY`/`LLM_BASE_URL`, if complete; then none. `LLM_*` are optional in `loadConfig`.
- `ADMIN_USERS`: a comma list of Salesforce usernames (case-insensitive) or user ids (15 or 18 alphanumeric characters). Empty means no admins.
- Admin API: 401 when signed out, 403 for a non-admin. PUT and POST require `content-type: application/json`. If an `Origin` header is present, it must equal the origin of `cfg.sfCallbackUrl`, else 403.
- New `ErrorCode` `LLM_NOT_CONFIGURED`. User copy in EN: "No AI model is set up yet. Ask an administrator." In ID: "Model AI belum diatur. Hubungi administrator."
- Logs: no key, no username, no question text. The Salesforce user id is allowed, as in the existing logs.
- All UI strings go in `messages/en.json` and `messages/id.json`. Components use the existing glass classes and tokens, with no hex colours.
- The orchestrator, tools, prompts and number guarantee stay unchanged.

## Review Focus

1. The settings file exists but `TOKEN_ENC_KEY` changed. Chat must fall back (env, then none) without crashing, and GET reports `activeProblem: 'unreadable'`. Test this in Task 2.
2. A non-admin, or a signed-in user with a stale token file that has no `username`, calls `PUT /api/admin/llm`. The response must be 403, and the file must be unchanged. Test this in Task 4.
3. An admin saves a model with the key left blank, for a provider that already has a key. The existing key must be kept, not wiped. Test this in Task 2 (store) and Task 4 (route).
4. The provider error text contains the key, for example "Incorrect API key sk-…abcd". The Test endpoint result must not contain the key. Test this in Task 4.
5. `.env` has no `LLM_*` and there is no settings file. Sign-in and `/api/reports` must work, and chat must stream an `LLM_NOT_CONFIGURED` error. Test this in Task 1 (config) and Task 5 (chat route).

---

### Task 1: Provider registry and optional LLM config

**Files:**
- Modify: `src/server/config.ts`, `src/server/llm/index.ts`, `src/server/types.ts` (add `LLM_NOT_CONFIGURED` to `ErrorCode`), `.env.example`
- Test: `src/server/config.test.ts`, `src/server/llm/llm.test.ts`

**Interfaces:**
- Produces:
  - `export type ProviderId = 'openai'|'anthropic'|'gemini'|'deepseek'|'custom'` and `export const PROVIDER_IDS: readonly ProviderId[]` in UI order.
  - `export type LlmSelection = { provider: ProviderId; model: string; apiKey: string; baseUrl?: string }`, in `src/server/llm/index.ts`.
  - `getProvider(sel: LlmSelection, deps?): LlmProvider`.
  - `isCompleteSelection(sel: Partial<LlmSelection>): boolean`.
  - `Config` loses the required `llmProvider/llmModel/llmApiKey` and gains `envLlm: LlmSelection | null` and `adminUsers: string[]` (trimmed, lower-cased usernames, ids kept as given).

- [ ] **Step 1: Write the failing tests**
  - `loadConfig` without any `LLM_*` succeeds, with `envLlm === null`.
  - With `LLM_PROVIDER=gemini, LLM_MODEL=m, LLM_API_KEY=k`, `envLlm` equals `{provider:'gemini',model:'m',apiKey:'k'}`.
  - `LLM_PROVIDER=custom` with `LLM_BASE_URL=http://10.0.0.5:8000/v1` and no key gives `envLlm.apiKey === ''`. `LLM_PROVIDER=bogus` throws.
  - `ADMIN_USERS=' Alice@X.com ,005xx0000012345AAA'` gives `adminUsers` equal to `['alice@x.com','005xx0000012345AAA']`.
  - `getProvider` with a fake openai constructor: for `gemini` the ctor gets `baseURL` equal to the Gemini URL; for `deepseek`, the DeepSeek URL; for `custom` with an empty key, `apiKey: 'none'` and `baseURL` equal to the given URL; for `openai`, no `baseURL`. For `anthropic` the fake anthropic constructor gets `apiKey`.
  - `isCompleteSelection`: `{provider:'custom',model:'m',baseUrl:'http://h/v1',apiKey:''}` is true; `{provider:'openai',model:'m',apiKey:''}` is false; `{provider:'custom',model:'m',apiKey:''}` is false.

- [ ] **Step 2: Run** `pnpm vitest run src/server/config.test.ts src/server/llm/llm.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - In `loadConfig`: `envLlm` is null unless provider and model are set and `isCompleteSelection` holds.
  - Fix every existing caller and test of `cfg.llmProvider/llmModel/llmApiKey`. `grep -rn "llmProvider\|llmModel\|llmApiKey" src scripts` must end empty, apart from the new names.
  - `scripts/eval-llm.ts` uses `cfg.envLlm` and exits 2 with a clear message when it is null.
  - Add `ADMIN_USERS=` and `LLM_BASE_URL=` to `.env.example`.

- [ ] **Step 4: Run** `pnpm vitest run` and `pnpm tsc --noEmit`. Expected: all PASS.

- [ ] **Step 5: Commit** with the message `feat(llm): provider registry (gemini, custom) and optional env LLM config`.

### Task 2: Settings store and effective selection

**Files:**
- Create: `src/server/llm/settings.ts`, `src/server/llm/settings.test.ts`

**Interfaces:**
- Consumes: `LlmSelection`, `ProviderId`, `isCompleteSelection` (Task 1); `seal`, `open`.
- Produces:
  - `type ProviderView = { model: string; baseUrl?: string; hasKey: boolean; keyLast4?: string; updatedAt?: number }`.
  - `type SettingsView = { active: ProviderId | null; source: 'settings'|'env'|'none'; activeProblem: 'incomplete'|'unreadable'|null; effective: { provider: ProviderId; model: string } | null; providers: Record<ProviderId, ProviderView> }`.
  - `readSettingsView(cfg): Promise<SettingsView>`.
  - `updateProvider(cfg, userId: string, input: { provider: ProviderId; model?: string; baseUrl?: string | null; apiKey?: string; clearKey?: boolean; makeActive?: boolean }): Promise<{ changed: ('model'|'baseUrl'|'key'|'active')[] }>`. It throws `Error('INCOMPLETE')` when `makeActive` is set on an incomplete provider.
  - `getSavedSelection(cfg, provider): Promise<LlmSelection | null>`, which decrypts the key.
  - `resolveEffectiveSelection(cfg): Promise<LlmSelection | null>`.

- [ ] **Step 1: Write the failing tests.** Use a temporary `dataDir`.
  - A missing file gives `source` equal to `env` when `cfg.envLlm` is set, else `none`.
  - Save a key, model and `makeActive` for `anthropic`. The view then shows `active:'anthropic'`, `source:'settings'`, `hasKey:true`, `keyLast4` equal to the last 4 characters. The raw file contains neither the key nor its first 8 characters. The file mode is `0o600` and the folder mode `0o700`.
  - `updateProvider` with `model` only keeps the existing key (Review Focus 3). `clearKey` removes it.
  - `makeActive` on `openai` without a key throws `INCOMPLETE`.
  - Clearing the active provider's key gives `activeProblem:'incomplete'`, and resolve falls back to env.
  - The file sealed with key A and read with cfg key B gives `activeProblem:'unreadable'`, resolve falls back to env or null, and nothing throws (Review Focus 1).
  - Corrupt JSON is treated like a missing file.
  - `custom` with `baseUrl` and no key can be made active.

- [ ] **Step 2: Run** `pnpm vitest run src/server/llm/settings.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the file shape `{ version: 1, active, providers: { [id]: { model, baseUrl?, keySealed?, keyLast4?, updatedAt, updatedBy } } }`.
  - Write atomically, as `saveTokens` does.
  - Read the file fresh on each call, with no cache.
  - A key that fails to decrypt makes that provider unusable without throwing.

- [ ] **Step 4: Run** `pnpm vitest run src/server/llm`. Expected: PASS.

- [ ] **Step 5: Commit** with the message `feat(llm): encrypted provider settings store and effective selection`.

### Task 3: Admin identity

**Files:**
- Modify: `src/server/auth/tokenStore.ts` (`StoredTokens.username?: string`), `src/server/auth/oauth.ts`
- Create: `src/server/auth/admin.ts`, `src/server/auth/admin.test.ts`
- Test: `src/server/auth/oauth.test.ts`

**Interfaces:**
- Produces:
  - `isAdmin(cfg, tokens: Pick<StoredTokens,'userId'|'username'>): boolean`.
  - `requireAdmin(cfg, cookieValue): Promise<{ tokens: StoredTokens } | { status: 401 | 403 }>`, built on `getUserCtx`.

- [ ] **Step 1: Write the failing tests.**
  - `isAdmin` is true for a username match in any case, and true for an exact 18-character id match.
  - A 15-character id in the list matches the first 15 characters of an 18-character user id.
  - It is false for an empty list, and false when `username` is undefined and the id is not listed.
  - In the oauth test, the code exchange with a fake fetch makes one GET to `${instance_url}/services/data/${cfg.sfApiVersion}/query?q=` plus the URL-encoded `SELECT Username FROM User WHERE Id = '<userId>'`, with the bearer token. The stored tokens then have `username`.
  - When that fetch fails or returns non-200, the exchange still succeeds with `username` undefined.
  - A userId not matching `/^[A-Za-z0-9]{15,18}$/` skips the query.

- [ ] **Step 2: Run** `pnpm vitest run src/server/auth`. Expected: FAIL.

- [ ] **Step 3: Implement.** Log a warning without the username when the lookup fails. `refreshTokens` keeps the existing `username`.

- [ ] **Step 4: Run** `pnpm vitest run src/server/auth`. Expected: PASS.

- [ ] **Step 5: Commit** with the message `feat(auth): ADMIN_USERS admin check with username captured at sign-in`.

### Task 4: Admin API routes

**Files:**
- Create: `src/app/api/admin/llm/route.ts` (GET, PUT), `src/app/api/admin/llm/test/route.ts` (POST), `src/app/api/admin/llm/admin-llm.test.ts`
- Create: `src/server/llm/testProvider.ts`, with its test

**Interfaces:**
- Consumes: `requireAdmin`, `readSettingsView`, `updateProvider`, `getSavedSelection`, `getProvider`.
- Produces:
  - GET returns `SettingsView`.
  - PUT takes the body as in `updateProvider` and returns `SettingsView`; a body with `INCOMPLETE` gives 400 `{code:'INCOMPLETE'}`.
  - POST `/test` takes `{provider}` and returns `{ ok: true } | { ok: false, reason: 'auth'|'model'|'timeout'|'no_tools'|'unreachable'|'not_saved'|'other' }`.
  - `testProvider(sel, deps?): Promise<TestResult>`.

- [ ] **Step 1: Write the failing route tests** (in-process, as `src/app/api/chat/route.test.ts` does).
  - Signed out gives 401. A non-admin gives 403 on GET, PUT and POST, and after a non-admin PUT the file bytes are unchanged (Review Focus 2).
  - GET JSON never contains a saved test key.
  - PUT then GET round-trips the model and `keyLast4`.
  - PUT with `content-type: text/plain` gives 415. PUT with `Origin: https://evil.example` gives 403.
  - PUT `baseUrl` on `openai` gives 400. A model with a newline gives 400. A model longer than 200 characters gives 400.
  - PUT with a model and no key keeps `hasKey:true` (Review Focus 3).
  - Each successful PUT writes one `log.info('llm_settings', {userId, provider, model, changed})` that contains no key.
  - In the `testProvider` unit test, a fake provider that throws `{status:401, message:'Incorrect API key sk-abcd1234wxyz'}` gives `{ok:false, reason:'auth'}`. The serialized result does not contain `sk-abcd` (Review Focus 4).
  - Status 404 gives `model`. A timeout gives `timeout`. A reply with no tool call to the dummy tool gives `no_tools`.

- [ ] **Step 2: Run** `pnpm vitest run src/app/api/admin src/server/llm`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - zod strict bodies. The model must match `/^[^\u0000-\u001f]{1,200}$/`. `baseUrl` must parse with `new URL` and have the `http:` or `https:` protocol. `apiKey` has 1 to 500 characters.
  - The test sends `[{role:'user',content:'Call the ping tool.'}]` with one tool `ping` and no parameters, and passes when the reply contains a `ping` tool call. It uses a 20 s timeout.
  - All responses carry `cache-control: no-store`.

- [ ] **Step 4: Run** `pnpm vitest run` and `pnpm tsc --noEmit`. Expected: PASS.

- [ ] **Step 5: Commit** with the message `feat(api): admin LLM settings and provider test endpoints`.

### Task 5: Chat uses the effective selection, with the model label

**Files:**
- Modify: `src/app/api/chat/route.ts`, `src/lib/chatClient.ts` (add `LLM_NOT_CONFIGURED`; the answer event gains `model?: { provider: ProviderId; model: string }`), `src/components/chat/ErrorNotice.tsx`, `src/components/chat/AnswerCard.tsx` (or `SourceFooter.tsx`), `messages/en.json`, `messages/id.json`
- Test: `src/app/api/chat/route.test.ts`, `src/components/chat/chat.test.tsx`

**Interfaces:**
- Consumes: `resolveEffectiveSelection`, `getProvider`.
- Produces: the chat NDJSON answer event `{ type:'answer', answer, model: { provider, model } }`. The orchestrator is unchanged; the route adds `model`.

- [ ] **Step 1: Write the failing tests.**
  - With no env LLM and no settings, POST `/api/chat` streams `{type:'error',code:'LLM_NOT_CONFIGURED'}` (Review Focus 5).
  - With settings active for `gemini`/`m1`, the answer event has `model` equal to `{provider:'gemini',model:'m1'}`.
  - `ErrorNotice` renders the EN copy for `LLM_NOT_CONFIGURED`.
  - The answer card renders "Answered by Gemini · m1". The ID locale renders "Dijawab oleh Gemini · m1".
  - Display names: OpenAI, Claude, Gemini, DeepSeek, Custom.

- [ ] **Step 2: Run** the two test files. Expected: FAIL.

- [ ] **Step 3: Implement.** The request log adds `provider` and `model`.

- [ ] **Step 4: Run** `pnpm vitest run`. Expected: PASS.

- [ ] **Step 5: Commit** with the message `feat(chat): use admin-selected model, label answers, LLM_NOT_CONFIGURED`.

### Task 6: Settings page, Sidebar link, docs

**Files:**
- Create: `src/app/[locale]/(app)/settings/page.tsx` (server: `notFound()` unless admin), `src/components/settings/LlmSettings.tsx` (client), `src/components/settings/settings.test.tsx`
- Modify: `src/app/[locale]/(app)/layout.tsx` (pass `isAdmin`), `src/components/shell/AppShell.tsx` and `Sidebar.tsx` (show a "Settings" link `/${locale}/settings` only when `isAdmin`), `messages/en.json`, `messages/id.json`, `docs/SETUP-SANDBOX.md`

**Interfaces:**
- Consumes: GET, PUT and POST `/test` from Task 4; `PROVIDER_IDS`.

- [ ] **Step 1: Write the failing tests** (Testing Library, with fetch stubbed).
  - Sidebar without `isAdmin` has no Settings link; with it, the link exists.
  - `LlmSettings` renders five cards in the order OpenAI, Claude, Gemini, DeepSeek, Custom. Only Custom has a Base URL field.
  - A saved key shows "Saved •••• abcd", and the key input is empty.
  - Save sends PUT with the key only when the input is non-empty.
  - "Use for everyone" is disabled on an incomplete card.
  - The banner shows "Active: Claude · m" for source settings, "Using the server default from .env" for env, "No model set" for none, and the `activeProblem` text when set.
  - The Test button shows the result text for `ok` and for each `reason`.

- [ ] **Step 2: Run** `pnpm vitest run src/components`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - Glass cards like the existing shell. Password input with `autocomplete="off"`. The key input is cleared after a successful save.
  - Model placeholders, as examples only: `gpt-4.1`, `claude-sonnet-5-5`, `gemini-2.5-pro`, `deepseek-chat`, `your-model`.
  - Docs: in part E, `LLM_*` become optional and `ADMIN_USERS` and `LLM_BASE_URL` are added. Add a new section "Choose the AI model (admin)".

- [ ] **Step 4: Run** `pnpm vitest run`, `pnpm tsc --noEmit` and `pnpm build`. Expected: all PASS.

- [ ] **Step 5: Commit** with the message `feat(ui): admin Settings page for the AI model`.
