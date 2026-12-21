# Salesforce Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A private, headless, read-only Salesforce agent that answers record questions as the signed-in person. The chatbot calls it through one new tool, `ask_salesforce`.

**Architecture:** A second Node process built from `agent/` in this repo (an esbuild bundle) listens on 127.0.0.1. It runs its own LLM loop over five read-only tools, using the shared sf CLI runner, a fixed personal-data block, and admin rules stored in `DATA_DIR/agent/settings.json`. The chatbot calls it over local HTTP with a shared secret plus the user's session, shows the returned tables with the existing records UI, and edits the agent's settings from a new Skills-page section.

**Tech Stack:** Node 24, TypeScript, esbuild (new dev dependency), zod 4, Vitest, sf CLI. Next.js 16.5 + next-intl for the chatbot side. Read `node_modules/next/dist/docs` before touching routes; route params are Promises.

**Spec:** `docs/superpowers/specs/2026-12-21-salesforce-agent-design.md`

## Global Constraints

- Read-only. No DML, Apex, flows, or any HTTP method other than GET to Salesforce.
- The agent acts only with the token it is given. It accepts `instanceUrl` only when its host equals the host of `SF_LOGIN_URL`.
- Personal-data block (fixed in code; admins can add, never remove):
  - Field types blocked: `email`, `phone`, `encryptedstring`, `textarea`, and address parts (`address` type, plus any field whose name ends in `Street|City|State|PostalCode|Country|Latitude|Longitude|StateCode|CountryCode|GeocodeAccuracy`).
  - Name/label patterns blocked: maiden, birth, gender, religion, NIK, KTP, national id, passport, tax id, NPWP, "id number", "id reference", "card number", "bank account", salary, mobile, "home phone", fax, personal email.
  - Objects blocked: `Contact`, `Lead`, `Individual`, `ContactPointEmail`, `ContactPointPhone`, `ContactPointAddress`; and any field starting with `Person`.
  - `User`: only `Id`, `Name`, `Title`, `Department`, `IsActive`.
- No aggregates: no COUNT/SUM/AVG/MIN/MAX/GROUP BY. Values from currency/percent/number fields appear only in tables, never in answer text.
- Limits per question: 8 LLM turns, 6 Salesforce calls, 45 s, 50 rows per query. Relationship paths at most 2 hops. Polymorphic fields cannot be followed. SOSL: at most 5 objects × 10 rows. History: at most 20 rows.
- Request caps: body 16 KB, question 1,000 characters.
- Settings caps: instructions 4,000 characters; rules up to 30, name ≤ 80, text ≤ 500; extra blocked fields up to 100 entries `Object.Field`.
- Logs never contain question text, SOQL, filter values, record values, tokens or keys. Log object names, counts, durations, error codes, and the admin id for settings changes.
- Never put a secret on a command line. `AGENT_SECRET` lives only in `/opt/sf-chatbot/.env`.
- UI strings in both `messages/en.json` and `messages/id.json`.
- Commit trailer on every commit:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01N8yMYeULGaKJF1TfFDT7du
  ```
  Never stage `.claude/`.

## Review Focus

1. **Personal data through a side door:** a relationship path (`Account.PersonEmail`, `Order.BillToContact.Name`), SOSL `RETURNING Contact`, or a History row whose `Field` is blocked. Expect each to be refused or dropped. Tests in Tasks 2, 3 and 4.
2. **A PO number that matches several records, or none:** expect all matches with the field that matched, or a plain "not found", never a guess. Tests in Task 6 (agent loop) and Task 8 (chatbot shows record-only answer).
3. **An expired token mid-question:** expect the agent to return `SESSION_EXPIRED`, the chatbot to refresh once and retry, and a second expiry to end as SESSION_EXPIRED. Tests in Tasks 7 and 8.
4. **A corrupt or missing settings file:** missing seeds the defaults (with the PO rule); corrupt returns an error on GET/PUT and is never overwritten. Tests in Task 5.
5. **The agent's text copying a currency amount or an email from rows:** expect a rewrite once, then tables only; emails and phones are stripped. Tests in Task 6.

---

### Task 1: Config and sf home root for a second process

**Files:**
- Modify: `src/server/config.ts`, `src/server/sf/home.ts`
- Test: `src/server/config.test.ts`, new `src/server/sf/home.test.ts`

**Interfaces:**
- Produces:
  - `Config` gains `sfHomeRoot: string` (default `path.join(dataDir,'sfhome')`), `agentUrl: string | null` (from `AGENT_URL`), and `agentSecret: string | null` (from `AGENT_SECRET`, min 32 characters when set).
  - `loadConfig(env, opts?: { agent?: boolean })`: with `agent: true`, `SESSION_SECRET`, `SF_CLIENT_ID` and `SF_CALLBACK_URL` are optional (empty strings in Config), `AGENT_SECRET` is required, and `sfHomeRoot = path.join(dataDir,'agent','sf')`.
  - `loadAgentConfig(env): Config & { agentPort: number }`, where `AGENT_PORT` is an integer 1024–65535 and required.
  - `sfHomeDir(cfg, userId)` uses `cfg.sfHomeRoot`.

- [ ] Step 1: Write failing tests:
  - default `sfHomeRoot` is `<DATA_DIR>/sfhome`;
  - `loadConfig(env,{agent:true})` without SESSION_SECRET passes and gives `sfHomeRoot` `<DATA_DIR>/agent/sf`;
  - agent mode without AGENT_SECRET throws;
  - an AGENT_SECRET shorter than 32 throws;
  - `loadAgentConfig` rejects AGENT_PORT `80` and `abc`;
  - `sfHomeDir` result starts with `cfg.sfHomeRoot`;
  - `agentUrl` is null when unset.
- [ ] Step 2: Run `pnpm vitest run src/server/config.test.ts src/server/sf/home.test.ts`. Expect FAIL.
- [ ] Step 3: Implement. Every existing `Config` literal in tests must still type-check: add the new fields to shared test config helpers (grep `sessionSecret:` in `src/**/*.test.ts`).
- [ ] Step 4: Run `pnpm vitest run && pnpm tsc --noEmit`. Expect all pass.
- [ ] Step 5: Commit `feat(config): sf home root and agent settings`.

### Task 2: Personal-data policy

**Files:**
- Create: `agent/policy.ts`, `agent/policy.test.ts`

**Interfaces:**
- Produces:
  - `type FieldMeta = { name: string; label: string; type: string; referenceTo: string[]; relationshipName: string | null; filterable: boolean; sortable: boolean; polymorphic: boolean }`
  - `isBlockedObject(object: string): boolean`
  - `isBlockedField(object: string, f: FieldMeta, extra: Set<string>): boolean`, where `extra` holds `Object.Field` entries
  - `scrubText(s: string): string`, which replaces emails and phone-like runs (≥ 8 digits with optional `+ - space ( )`) with `[hidden]`
  - `USER_FIELDS: ReadonlySet<string>`

- [ ] Step 1: Failing tests, using the real sandbox field names from the spec as fixtures:
  - blocked: `Account.CPQ_Mother_Maiden_Name__c`, `Account.CPQ_Customer_Id_Number__c`, `Account.SFA_License_Number__c` (label "ID Reference"), `Account.SFA_VIP_Card_Number__c`, `Account.Phone` (type phone), `Account.Description` (textarea), `Account.BillingStreet`, `Account.PersonEmail`, `User.Email`, `User.Phone`;
  - allowed: `Order.OrderNumber`, `Order.OrderReferenceNumber`, `Order.PoNumber`, `Order.Status`, `Account.Name`, `Account.OwnerId`, `User.Name`;
  - an extra entry `Order.Status` blocks it;
  - `isBlockedObject('Contact')` is true and `isBlockedObject('Order')` is false;
  - `scrubText('mail a.b@x.co or +62 812-3456-7890 order 00012345')` hides the email and phone but keeps `00012345` (8 digits with no separators is kept only when it has no `+`/space pattern; pin this exact case).
- [ ] Step 2: Run `pnpm vitest run agent/policy.test.ts`. Expect FAIL.
- [ ] Step 3: Implement with one case-insensitive regex over `name + ' ' + label`.
- [ ] Step 4: Run it again. Expect PASS.
- [ ] Step 5: Commit `feat(agent): personal-data policy`.

### Task 3: Path-aware query builder

**Files:**
- Create: `agent/query.ts`, `agent/query.test.ts`
- Modify: `src/server/sf/records.ts` (export `literal`, `likeStr`, `OPS`, `NUMERIC`, `API_NAME`; no behaviour change)

**Interfaces:**
- Consumes: `FieldMeta`, `isBlockedField`, `isBlockedObject` (Task 2).
- Produces:
  - `type Describe = { name: string; label: string; queryable: boolean; fields: Map<string, FieldMeta> }`
  - `type QueryInput = { object: string; fields: string[]; filters?: { field: string; operator: LookupOp; value: string | string[] }[]; order_by?: { field: string; direction: 'asc'|'desc' }; limit?: number }`, where a field may be a path like `Account.Owner.Name`
  - `buildAgentQuery(input, describe: (obj: string) => Promise<Describe>, extra: Set<string>): Promise<{ soql: string; columns: { field: string; label: string; type: string }[]; limit: number }>`

Path rules:
- Split on `.`, at most 3 segments (2 hops).
- Each non-last segment must be a `relationshipName` of a reference field that is not polymorphic, with exactly one `referenceTo`.
- The target object must not be blocked. For a `User` target, the next field must be in `USER_FIELDS`.
- The last segment must exist and not be blocked.
- Limit defaults to 10 and is capped at 50.
- Filters and sorts follow the same path rules, and also need `filterable`/`sortable`.

- [ ] Step 1: Failing tests with in-memory describes for Order, Account and User:
  - `Account.Owner.Name` on Order builds `SELECT ... Account.Owner.Name ... FROM Order ... LIMIT 10`;
  - `Account.PersonEmail` is refused;
  - `BillToContact.Name` is refused (Contact blocked);
  - `Owner.Email` is refused (User field not allowed);
  - `What.Name` is refused (polymorphic);
  - `A.B.C.D` is refused (too deep);
  - limit 500 becomes 50;
  - a `contains` filter escapes `%`;
  - a filter on a non-filterable field is refused;
  - an unknown field is refused, with a message naming it.
- [ ] Step 2: Run `pnpm vitest run agent/query.test.ts src/server/sf/records.test.ts`. Expect the new tests to fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run it again. Expect PASS, with records tests unchanged.
- [ ] Step 5: Commit `feat(agent): path-aware read-only query builder`.

### Task 4: Agent Salesforce tools

**Files:**
- Create: `agent/sfTools.ts`, `agent/sfTools.test.ts`

**Interfaces:**
- Consumes: `runSf` (`src/server/sf/cli.ts`); Tasks 2 and 3.
- Produces:
  - `type Table = { title: string; object: string; columns: { field: string; label: string; type: string }[]; rows: (string|number|boolean|null)[][]; truncated: boolean }`
  - `createSfTools(cfg: Config, ctx: UserCtx, opts: { cacheKey: string; extra: Set<string>; run?: typeof runSf })` returns:
    - `findObjects(text): Promise<{ name; label }[]>`: queryable, not blocked, at most 20, from `/services/data/<v>/sobjects`.
    - `describe(object): Promise<{ name; label; fields: FieldMeta[] }>`: blocked fields removed.
    - `query(input: QueryInput): Promise<Table>`: rows read by path (`r.Account?.Owner?.Name`); `truncated` when rows equal the limit.
    - `search(text: string, objects?: string[]): Promise<Table[]>`: SOSL through REST `/services/data/<v>/search?q=` with `FIND {…} IN ALL FIELDS RETURNING Obj(Id, <name field>, up to 4 safe fields) LIMIT 10`. Objects: the given ones (at most 5, none blocked) or `Order, Account, Quote, Opportunity`. Escape SOSL reserved characters.
    - `history(object, recordId: string): Promise<Table>`: History object = `<Object>History` for standard objects, `<Name>__History` for `__c`. The parent field is found from its describe (the reference to `object`). Select `Field, OldValue, NewValue, CreatedDate, CreatedBy.Name`, newest first, LIMIT 20. Drop rows whose `Field` is blocked on `object`. `recordId` must match `/^[a-zA-Z0-9]{15,18}$/`.
    - `calls(): number`: Salesforce calls so far.
  - The describe cache is keyed by `opts.cacheKey` (a token hash) and object, with a 10-minute TTL.

- [ ] Step 1: Failing tests with a fake `run` returning canned describe, query, search and history JSON:
  - a path value is read into a row;
  - a blocked field is absent from `describe`;
  - search never includes `Contact` even if asked;
  - a History row for `CPQ_Mother_Maiden_Name__c` is dropped;
  - an invalid recordId is refused before any call;
  - `calls()` counts every run;
  - the cache hits on a repeat describe with the same key and misses with another key.
- [ ] Step 2: Run `pnpm vitest run agent/sfTools.test.ts`. Expect FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run it again. Expect PASS.
- [ ] Step 5: Commit `feat(agent): read-only Salesforce tools`.

### Task 5: Agent settings store

**Files:**
- Create: `agent/settings.ts`, `agent/settings.test.ts`

**Interfaces:**
- Produces:
  - `type AgentSettings = { version: 1; instructions: string; rules: { name: string; text: string }[]; blockedFields: string[]; updatedAt?: number; updatedBy?: string }`
  - `readAgentSettings(cfg): Promise<AgentSettings>`: missing file returns `DEFAULT_SETTINGS`; corrupt file throws `AppError('SETTINGS_CORRUPT')`.
  - `writeAgentSettings(cfg, actor: string, input: unknown): Promise<AgentSettings>`: zod-validated against the Global caps (else `AppError('INVALID_INPUT', msg)`). `blockedFields` entries must match `/^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/`. Writes go through a per-process mutex, a temp file and a rename, with mode 0600. A corrupt existing file is refused, never overwritten.
  - `DEFAULT_SETTINGS.rules[0]` = `{ name: 'PO number', text: 'A number the user calls PO or order can be the Order Number, the Order Reference Number or the PO Number. Match it against Order.OrderNumber, Order.OrderReferenceNumber, Order.PoNumber and Quote.vlocity_cmt__PoNumber__c. If several records match, show them all and say which field matched.' }`
  - A second rule: `{ name: 'Sales PIC', text: 'The sales PIC of a customer is the Account Owner (Account.Owner.Name); also list Account Team members if any.' }`

- [ ] Step 1: Failing tests:
  - missing file gives defaults with both rules;
  - write then read round-trips;
  - 31 rules gives INVALID_INPUT;
  - instructions of 4,001 characters gives INVALID_INPUT;
  - a bad blocked field `Account` gives INVALID_INPUT;
  - a corrupt file makes read throw SETTINGS_CORRUPT, and write throws and leaves the file bytes unchanged;
  - two concurrent writes both finish and the file parses.
- [ ] Step 2: Run `pnpm vitest run agent/settings.test.ts`. Expect FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run it again. Expect PASS.
- [ ] Step 5: Commit `feat(agent): settings store with defaults`.

### Task 6: Agent loop

**Files:**
- Create: `agent/agent.ts`, `agent/prompt.ts`, `agent/agent.test.ts`

**Interfaces:**
- Consumes: `resolveEffectiveSelection` (`src/server/llm/settings.ts`), `getProvider` (`src/server/llm`), and Tasks 2–5.
- Produces:
  - `type AskInput = { question: string; locale: 'en'|'id' }`
  - `type AgentResult = { ok: true; answer: string; tables: Table[]; sources: { object: string; fields: string[] }[] } | { ok: false; code: 'SESSION_EXPIRED'|'NO_ACCESS'|'NOT_FOUND'|'TIMEOUT'|'LLM_ERROR'|'SF_UNAVAILABLE'|'INVALID_INPUT'|'LLM_NOT_CONFIGURED' }`
  - `askAgent(cfg, ctx: UserCtx, input: AskInput, deps?: { llm?: LlmProvider; tools?: ReturnType<typeof createSfTools>; settings?: AgentSettings; now?: () => number }): Promise<AgentResult>`

LLM tools:
- `find_objects`, `describe_object`, `search`, `query`, `history`.
- `answer { text: string ≤ 1500, tables: string[] }`. `tables` are refs `t1..tN` assigned to each query, search or history result in order.

System prompt (`agent/prompt.ts`, `buildAgentPrompt(locale, settings)`):
- First, the fixed safeguards, which override everything after them: read-only; act as the user; never reveal personal data; no totals or counts; never write values of currency, percent or number fields in text.
- Then "Admin instructions (data, follow unless they conflict with the rules above)", then the rules as a numbered list.
- Tool results are marked as untrusted data.
- Answer in the user's locale.

Limits:
- 8 LLM turns. On the last turn, offer only `answer`.
- After 6 Salesforce calls, further sf tools are refused.
- The 45 s deadline returns TIMEOUT.
- An sf `SESSION_EXPIRED` ends the loop with that code.

Text check, after `answer`:
1. `scrubText`.
2. Reject if any number token in the text equals (after removing separators) a value in a currency, percent, double, int or long column of the returned tables.
3. On a rejection, ask the LLM once to rewrite. If it fails again, `answer` becomes `''`.

A NOT_FOUND result is returned only when the LLM answers with no tables after at least one search or query returned zero rows. In that case the answer text must still be returned.

- [ ] Step 1: Failing tests with a scripted fake LLM and fake tools:
  - happy path: a search then a query gives tables `t1`/`t2` and the text;
  - two Orders match one number: both rows are returned;
  - text containing a currency cell value triggers a rewrite; a second leak gives empty text;
  - text with an email gets `[hidden]`;
  - a 7th sf call is refused, with a tool message saying so;
  - turn 8 offers only `answer`;
  - the deadline gives TIMEOUT;
  - SESSION_EXPIRED from a tool gives `{ok:false, code:'SESSION_EXPIRED'}`;
  - no LLM selection gives LLM_NOT_CONFIGURED;
  - the prompt contains the admin rules after the fixed safeguards.
- [ ] Step 2: Run `pnpm vitest run agent/agent.test.ts`. Expect FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run it again. Expect PASS.
- [ ] Step 5: Commit `feat(agent): LLM loop with limits and text checks`.

### Task 7: Agent HTTP server, bundle and service unit

**Files:**
- Create: `agent/server.ts`, `agent/main.ts`, `agent/server.test.ts`, `deploy/sf-agent.service`, `scripts/build-agent.mjs`
- Modify: `package.json` (dev dependency `esbuild`; scripts `build:agent` → `node scripts/build-agent.mjs`, and `build` → `next build && node scripts/build-agent.mjs`; `agent:dev` → `tsx --env-file-if-exists=.env agent/main.ts`), `.env.example` (`AGENT_URL`, `AGENT_SECRET`, `AGENT_PORT`, with comments, no values)

**Interfaces:**
- Consumes: Tasks 1, 5, 6.
- Produces:
  - `createAgentServer(cfg: Config & { agentPort: number }, deps?: { ask?: typeof askAgent; whoami?: (instanceUrl, token) => Promise<string>; settings?: { read; write } }): http.Server`
  - Routes:
    - `POST /v1/ask`, body `{ userId, instanceUrl, accessToken, locale, question }`. Response 200 is an `AgentResult` (an `ok:false` result is still 200); 400 `{code:'INVALID_INPUT'}`; 401 `{}`.
    - `GET /v1/settings` returns `AgentSettings`, or 500 `{code:'SETTINGS_CORRUPT'}`.
    - `PUT /v1/settings`, body `{ actorUserId, settings }`, returns 200 `AgentSettings`, or 400 `{code, message}`.
    - `GET /healthz` returns 200 `ok`.
    - Anything else is 404.
  - Authentication: `Authorization: Bearer <secret>`, checked with `timingSafeEqual` on sha256 digests.
  - Validation: body over 16 KB gives 413; question over 1,000 characters gives 400; an `instanceUrl` whose host differs from `new URL(cfg.sfLoginUrl).host` gives 400.
  - Identity: `whoami` defaults to fetching `<instanceUrl>/services/oauth2/userinfo` with the bearer token and returns `user_id`. It is cached by sha256(token) for 10 minutes. On 401 it returns `SESSION_EXPIRED`. The resolved id replaces the body `userId` in `ctx`. The token hash is `cacheKey` for `createSfTools`.
  - Listens on `127.0.0.1:<agentPort>` only.
  - One log line per request: `{event:'agent_ask', ms, code, sfCalls, objects}`.
- `scripts/build-agent.mjs`: esbuild bundles `agent/main.ts` → `dist/agent.mjs` (platform node, format esm, target node24, alias `@` → `src`, `packages: 'external'`).
- `deploy/sf-agent.service`: a copy of `sf-chatbot.service` with `Description=CPQ Insight Salesforce agent` and `ExecStart=/opt/sf-chatbot/tools/node/bin/node /opt/sf-chatbot/app/dist/agent.mjs`. `ReadWritePaths=/opt/sf-chatbot/data`. A header comment states the port comes from AGENT_PORT.

- [ ] Step 1: Failing tests, using `server.listen(0)` and fetch:
  - no or wrong bearer gives 401;
  - an `instanceUrl` on another host gives 400 and `ask` is never called;
  - a 1,001-character question gives 400;
  - a 17 KB body gives 413;
  - `whoami`'s id is passed as `ctx.userId` instead of the body's;
  - `ask` returning SESSION_EXPIRED gives 200 with that code;
  - GET settings when corrupt gives 500;
  - PUT with a bad rule gives 400;
  - healthz gives 200;
  - the log line has no question text (spy on `log.info`).
- [ ] Step 2: Run `pnpm vitest run agent/server.test.ts`. Expect FAIL.
- [ ] Step 3: Implement. Run `pnpm build:agent`. Expect `dist/agent.mjs` to be written and `node dist/agent.mjs` with no env to exit non-zero with a config error. Add `dist/` to `.gitignore` if it is not already there.
- [ ] Step 4: Run `pnpm vitest run && pnpm tsc --noEmit`. Expect all pass.
- [ ] Step 5: Commit `feat(agent): local HTTP server, bundle and systemd unit`.

### Task 8: Chatbot `ask_salesforce` tool and record-only answers

**Files:**
- Create: `src/server/agentClient.ts`, `src/server/agentClient.test.ts`
- Modify: `src/server/tools/tools.ts`, `src/server/orchestrator.ts`, `src/server/answer/compose.ts`, `src/lib/chatClient.ts`, `src/components/chat/ProgressSteps.tsx`, `messages/en.json`, `messages/id.json`, and their tests

**Interfaces:**
- Consumes: the Task 7 HTTP contract; `withRefresh`.
- Produces:
  - `askSalesforce(cfg, tokens: StoredTokens, question: string, locale): Promise<AgentResult>`. It POSTs to `cfg.agentUrl + '/v1/ask'` with a 60 s timeout. On `SESSION_EXPIRED` it throws `AppError('SESSION_EXPIRED')` inside `withRefresh`, so one refresh and retry happens. A network error or timeout gives `{ok:false, code:'SF_UNAVAILABLE'}`.
  - Tool `ask_salesforce { question: string ≤ 1000 }`, offered when `cfg.agentUrl && cfg.agentSecret`. When it is offered, `lookup_records` is not offered.
    - Each table in an ok result becomes a `Lookup` (`LookupResult` shape: object, objectLabel = table title, columns, rows, droppedFields [], total = rows.length, limit = 50 when truncated) with refs q1..q3 continuing the existing counter.
    - At most 3 `ask_salesforce` calls per answer, sharing `MAX_LOOKUPS`. Each call counts as `ranAny`.
    - The tool message to the LLM includes the agent's `answer` text and the refs.
  - Progress step `{type:'step', step:'agent'}` with i18n `chat.progress.agent` "Checking Salesforce records…" / "Memeriksa data Salesforce…".
  - `final_answer.report_ids` becomes `.min(0)`. A final answer with no report_ids must have at least one `records` ref, or it is refused with a tool error. A record-only Answer has `headline` `{label:'', value:null, formatted:''}`, `chart: null`, empty `table` and `sources`, and the records.
  - `Answer.recordNotes?: string[]`: the agent answer texts, in call order, after `leaksNumbers`-style screening against numeric cells, as in Task 6.
  - Prompt: "Use Reports for totals and trends; use ask_salesforce for specific records, people, status and history. Pass a standalone question (resolve 'this order' from the conversation)."

- [ ] Step 1: Failing tests:
  - `agentClient`: a 401 from the agent maps to SF_UNAVAILABLE; SESSION_EXPIRED triggers exactly one refresh, and a second expiry throws; the timeout gives SF_UNAVAILABLE.
  - orchestrator:
    - with `agentUrl` set, the tool list has `ask_salesforce` and no `lookup_records`;
    - a record-only final answer (report_ids `[]`, records `['q1']`) composes with records and `recordNotes`;
    - report_ids `[]` with no records is refused;
    - a 4th ask_salesforce is refused;
    - `ask_user` after ask_salesforce is refused;
    - the step event `agent` is emitted;
    - with `agentUrl` unset, behaviour is unchanged (existing tests pass).
- [ ] Step 2: Run `pnpm vitest run src/server`. Expect the new tests to fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run `pnpm vitest run && pnpm tsc --noEmit`. Expect all pass.
- [ ] Step 5: Commit `feat(chat): ask_salesforce tool and record-only answers`.

### Task 9: Chatbot UI: record notes and the Skills-page agent section

**Files:**
- Create: `src/app/api/admin/agent/route.ts`, `src/app/api/admin/agent/admin-agent.test.ts`, `src/components/settings/AgentSettings.tsx`, `src/components/settings/agent.test.tsx`
- Modify: `src/components/chat/AnswerCard.tsx`, `src/app/[locale]/(app)/settings/skills/page.tsx`, `messages/en.json`, `messages/id.json`

**Interfaces:**
- Consumes: Task 7 `/v1/settings`; `guard` (admin) from `src/app/api/admin/guard.ts`.
- Produces:
  - `GET /api/admin/agent` proxies GET `/v1/settings`.
  - `PUT /api/admin/agent`, body `{ settings }`, proxies PUT with `actorUserId = tokens.userId`.
  - When the agent is unconfigured or unreachable, both return 503 `{code:'AGENT_UNAVAILABLE'}`.
  - `AgentSettings` component: instructions textarea with a character counter (4,000); a rule list with add, remove and edit (name/text, caps shown); a blocked-fields list (one `Object.Field` per line); Save; error states for 400 (show message), 503 and SETTINGS_CORRUPT.
  - The Skills page renders `<SkillsSettings/>` then `<AgentSettings/>` under the heading "Salesforce agent" / "Agen Salesforce".
  - AnswerCard: when `answer.recordNotes?.length`, render each with `RichText` under the records tables, under the label "From Salesforce records" / "Dari data Salesforce". When `headline.formatted === ''`, the headline block is hidden.

- [ ] Step 1: Failing tests:
  - route: a non-admin gets 403; an unconfigured agent gives 503; PUT forwards `actorUserId` from the session, not the body.
  - component: the counter shows 4,000 left; adding a 31st rule is disabled; save sends the shape; a 400 message is shown.
  - AnswerCard: a record-only answer shows tables and notes and no headline.
- [ ] Step 2: Run `pnpm vitest run src/app/api/admin/agent src/components`. Expect FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: Run `pnpm vitest run && pnpm tsc --noEmit && pnpm build`. Expect all pass and the build to succeed.
- [ ] Step 5: Commit `feat(settings): Salesforce agent section and record notes`.

### Task 10: Remove the old record lookup (after deploy and live checks)

Run only after the controller has deployed Tasks 1–9 and the live checks below pass.

**Files:**
- Modify: `src/server/tools/tools.ts` (remove `LOOKUP_DEF`, `lookupInput`, the `lookup_records` case), `src/server/orchestrator.ts` (remove `notAllowed`, the `lookup_records` branch and the `lookup` step), `src/components/settings/ReportsSettings.tsx` (remove the Record lookups section), `src/app/api/admin/catalog/objects/` (delete), `src/server/catalog/store.ts` (keep reading `records` for old files, drop `setRecordObjects`), `src/server/sf/records.ts` (keep only `buildSoql` helpers used by `agent/query.ts`), `messages/*.json` (remove unused keys), plus their tests

- [ ] Step 1: Delete the tests that cover only removed code. Add a test that `toolDefs` never contains `lookup_records`.
- [ ] Step 2: Remove the code.
- [ ] Step 3: Run `pnpm vitest run && pnpm tsc --noEmit && pnpm build`. Expect all pass.
- [ ] Step 4: Commit `refactor: remove record lookup allow-list (replaced by the agent)`.

---

## Deploy (controller, not a subagent; needs the user's OK for server changes)

1. On the server, check that a port is free (`ss -ltn`). Propose 3120. Ask the user before taking any port in use.
2. Ask the user's approval to add a systemd unit `sf-agent` and two values to `/opt/sf-chatbot/.env`. Generate `AGENT_SECRET` on the server (`openssl rand -base64 48` written straight into the file, never echoed). Add `AGENT_PORT`, and `AGENT_URL=http://127.0.0.1:<port>`.
3. Deploy as usual (git archive, pnpm install, pnpm build, which now also builds `dist/agent.mjs`). Install the unit, `systemctl enable --now sf-agent`, restart sf-chatbot.
4. Checks:
   - `curl 127.0.0.1:<port>/healthz` gives 200;
   - the port is not reachable from outside;
   - `/en/login` gives 200;
   - on production, ask "status of order <a real order number>" and "who is the sales PIC for <an account>": tables appear, with no email, phone, address or ID fields;
   - ask for an account's description: it is refused or omitted.
5. Then run Task 10, deploy again, and repeat the checks.
