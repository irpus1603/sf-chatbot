# Approval Journey Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One question about a record's approval returns a drawn journey: done, rejected, in progress and not-reached steps, with earlier attempts summarised. Every user gets it.

**Architecture:** The headless agent gets one new read-only tool, `approval_journey`. It reads the approval runs, nodes and pending work items with SOQL, and the planned step order with one Metadata API `readMetadata` call made as the user. A planned order read successfully is shared for 7 days with users who cannot read setup. The agent returns a `journey` table plus a structured `journey` object, the same way it returns the relationship diagram. The chat carries the object to the answer, keeps it out of AI context, and draws it with a new self-contained component.

**Tech Stack:** TypeScript, zod 4, Vitest, Next.js 16 / React 19, next-intl, esbuild agent bundle.

**Spec:** docs/superpowers/specs/2026-12-22-approval-journey-design.md

## Global Constraints

- The agent is read-only and acts as the signed-in user. There is no service credential. The only non-GET request is the SOAP `readMetadata` POST.
- Never select or read `ProcessInstanceStep.Comments`, and never any User field outside `USER_FIELDS` (agent/policy.ts). People are shown only by `Name`.
- Blocked objects (`isBlockedObject`) are refused before any request. `record_id` must match `^[a-zA-Z0-9]{15,18}$`.
- `approval_journey` counts as exactly 1 Salesforce call, however many requests it makes. Input refused before any request counts 0.
- New code goes in new files. Existing files get only hook-ups: agent/agent.ts, agent/sfTools.ts, agent/prompt.ts, src/server/agentClient.ts, src/server/orchestrator.ts, src/server/answer/compose.ts, src/components/chat/AnswerCard.tsx, messages/en.json, messages/id.json.
- Logs never contain question text, SOQL, record values, names, step names, tokens or XML.
- The journey never reaches the outer AI (tool messages) or the follow-up context (history/store.ts `toContext`).
- Caps: at most 15 steps, 4 earlier attempts, 5 runs read, and 120 characters per step or actor name (after `scrubText`).
- Shared step order file: `<dir of agent settings file>/approval-steps.json`, mode 600. Entries hold only `{ savedAt, steps: [{ name, label, conditional }] }`. Reuse is limited to 7 days.
- Commit trailer:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01N8yMYeULGaKJF1TfFDT7du`
- Users who are not Technical see a new tool (`approval_journey`), because it is for everyone. The existing golden SHA tests for the outer chat's prompts and tool definitions must still pass unchanged, because the chat side does not change its prompts.

## Verified facts (sandbox, counts only)

| Fact | Value |
|---|---|
| ProcessInstance on Quote | 81 (Approved 53, Rejected 20, Pending 6, Removed 2); 9 quotes have more than 1 run |
| Reached nodes per run | at most 4; NodeStatus Approved/Rejected/Pending/Removed |
| Pending work items | 9, all Actor.Type = User |
| ProcessNode order field | none; ordering by Id is wrong in 7 of 36 runs |
| readMetadata ApprovalProcess | HTTP 200, about 550 ms; 9 of 10 Quote processes return ordered approvalStep |
| Step matching | ProcessNode.Name = approvalStep `<label>`: 32 of 37; DeveloperName = `<name>`: 4 of 37; unmatched: 1 |
| Not usable | Tooling `ApprovalProcess` (INVALID_TYPE); REST `/process/approvals/` (UNKNOWN_EXCEPTION) |

Queries (`<ids>` are SF_ID-checked values joined into a quoted list):
- `SELECT Id FROM <Object> WHERE Id = '<id>'` (access check)
- `SELECT Id, Status, CreatedDate, CompletedDate, ProcessDefinition.Name, ProcessDefinition.DeveloperName, SubmittedBy.Name FROM ProcessInstance WHERE TargetObjectId = '<id>' ORDER BY CreatedDate DESC LIMIT 5`
- `SELECT ProcessInstanceId, ProcessNodeName, ProcessNode.DeveloperName, NodeStatus, CreatedDate, CompletedDate, LastActor.Name FROM ProcessInstanceNode WHERE ProcessInstanceId IN (<ids>) ORDER BY CreatedDate`
- `SELECT ProcessInstanceId, Actor.Name, CreatedDate FROM ProcessInstanceWorkitem WHERE ProcessInstanceId IN (<ids>)`
- SOAP: POST `<instanceUrl>/services/Soap/m/<version without v>`, header `SOAPAction: ""`, `Content-Type: text/xml`. The body is a readMetadata envelope with `<m:type>ApprovalProcess</m:type><m:fullNames><Object>.<DeveloperName></m:fullNames>` and the user's token in `SessionHeader`.

## Review Focus

1. A run whose process changed after it ran, where a reached node has no planned step. The node is still drawn, appended in time order, and nothing is lost.
2. A user without setup access, with no saved order or one older than 7 days. They get reached steps only plus the note. There is no error and no SF_UNAVAILABLE.
3. A step label repeated within one process. Matching takes planned steps in order and never assigns two nodes to one step.
4. A record with approvals that the user cannot read. They get NO_DATA, and no approval rows leak.
5. An approval rejected and then resubmitted. The latest attempt is drawn, and the earlier one shows as "Attempt 1: rejected at <step>".

---

### Task 1: Metadata reader and shared step store (agent)

**Files:**
- Create: `agent/metadataRead.ts`, `agent/metadataRead.test.ts`, `agent/stepStore.ts`, `agent/stepStore.test.ts`

**Interfaces:**
- Produces:
  - `type PlannedStep = { name: string; label: string; conditional: boolean }`
  - `readApprovalSteps(ctx: UserCtx, apiVersion: string, fullName: string, fetchFn?: typeof fetch, timeoutMs = 10000): Promise<PlannedStep[] | 'refused'>`
    - Throws `AppError('SESSION_EXPIRED')` on an INVALID_SESSION_ID fault or HTTP 401.
    - Throws `AppError('SF_UNAVAILABLE')` on a network error or timeout.
    - Returns `'refused'` for any other SOAP fault, a non-200 response, or a result with no `approvalStep`.
  - `parseApprovalSteps(xml: string): PlannedStep[]`. Pure. Keeps only each `<approvalStep>`'s `<name>`, `<label>`, and whether it has `<entryCriteria>`. Steps keep document order. Values are XML-unescaped, then put through `scrubText` and cut to 120 characters.
  - `createStepStore(file: string, now = () => Date.now())` returns `{ get(key): Promise<PlannedStep[] | null>; put(key, steps): Promise<void> }`.
    - `get` returns null when an entry is missing, older than 7 days, or the file is missing or corrupt.
    - `put` writes atomically: a tmp file with mode 600, then rename. Writes are serialised like `writeAgentSettings`.
    - The file holds at most 500 keys; the oldest are dropped first.
    - `fullName` and `key` must match `^[A-Za-z][A-Za-z0-9_]{0,79}\.[A-Za-z][A-Za-z0-9_]{0,79}$`; otherwise `INVALID_TOOL_INPUT` and no request.

- [ ] **Step 1: Write failing tests**
  - `parseApprovalSteps` on a fixture with 3 steps (the 2nd has entryCriteria, a label contains `&amp;`) returns `[{name,label,conditional:false},{...,conditional:true},{...}]` in order, with `&` unescaped.
  - The XML never appears in a thrown error or a return value beyond those fields.
  - `readApprovalSteps`:
    - A mocked 200 response gives the parsed steps. The body contains the token only inside `<m:sessionId>`, and the URL is `/services/Soap/m/62.0` for `v62.0`.
    - A fault `sf:INSUFFICIENT_ACCESS` gives `'refused'`.
    - A fault `sf:INVALID_SESSION_ID` throws SESSION_EXPIRED.
    - A fetch rejection throws SF_UNAVAILABLE.
    - fullName `Quote.Foo'bar` throws INVALID_TOOL_INPUT before fetch.
  - `stepStore`:
    - A `put`/`get` round trip works.
    - `get` after 7 days + 1 ms (injected `now`) gives null.
    - A corrupt file gives null and `put` still works.
    - The file mode is 600.
    - Key 501 drops the oldest.

- [ ] **Step 2: Run** `pnpm vitest run agent/metadataRead.test.ts agent/stepStore.test.ts`. Expected: FAIL (modules missing).

- [ ] **Step 3: Implement** both files.
  - XML handling uses regexes over the fixed tags only. No XML library.
  - Use `AbortSignal.timeout(timeoutMs)`.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `feat(agent): read approval step order as the user and share it for 7 days`

### Task 2: approval_journey tool (agent)

**Files:**
- Create: `agent/approvalJourney.ts`, `agent/approvalJourney.test.ts`
- Modify: `agent/sfTools.ts` (expose `journey` via a count-once wrapper), `agent/agent.ts` (schema, tool def, exec case, `finish` returns `journey`), `agent/prompt.ts` (one TOOLS_GUIDE line)

**Interfaces:**
- Consumes: Task 1's `readApprovalSteps`, `createStepStore`, `PlannedStep`. Also `Table` (agent/sfTools.ts), `isBlockedObject`, `scrubText`, `checkObject`, and AppError.
- Produces:
  - `type JourneyStep = { name: string; status: 'done'|'rejected'|'pending'|'removed'|'skipped'|'not_reached'; actors: string[]; date: string | null; waitingDays: number | null; conditional: boolean }`
  - `type Journey = { process: string; status: 'Approved'|'Rejected'|'Pending'|'Removed'; plannedKnown: boolean; steps: JourneyStep[]; earlier: { attempt: number; status: string; endedAt: string | null; endedStep: string | null }[] }`
  - `createApprovalJourney(deps: { request(args: string[]): Promise<unknown>; readSteps(fullName: string): Promise<PlannedStep[] | 'refused'>; store: { get; put }; now?: () => number })` returns `{ journey(object: string, recordId: string): Promise<{ table: Table; journey: Journey }> }`
  - `Table.kind` gains `'journey'`.
  - `AgentResult` ok gains `journey?: Journey`.
  - Agent tool `approval_journey { object, record_id }` is in `TOOL_DEFS`, offered to every user. Description: "Approval progress of one record: steps done, in progress and still to come, as a journey."
  - TOOLS_GUIDE line: "- For the approval status or progress of one record, find the record first, then call approval_journey."

Rules for `journey()` (see the spec, "Design" and "Settled after review"):
- Run order: access check, runs, nodes, work items. NO_DATA "This record has not been submitted for approval." when there are no runs. The access query returning 0 rows → NO_DATA.
- Planned steps for the latest run come from `readSteps('<Object>.<DeveloperName>')`.
  - On success, call `store.put`.
  - On `'refused'`, use `store.get`.
  - If neither gives steps, `plannedKnown: false` and the table gets the note "Planned steps not readable with your access."
- Matching: walk the planned steps in order. Each takes the first unused reached node whose `ProcessNodeName` equals its label, else whose `ProcessNode.DeveloperName` equals its name. Unused reached nodes are appended in CreatedDate order.
- Status:
  - Node Approved → done; Rejected → rejected; Pending → pending; Removed → removed.
  - An unmatched planned step → `not_reached`. It becomes `skipped` instead when the run status is Approved.
  - `actors`: a pending step takes the Actor.Name values of the run's work items; other steps take `[LastActor.Name]`.
  - `date`: CompletedDate, else CreatedDate.
  - `waitingDays`: pending steps only, `floor((now - workitem CreatedDate) / 86400000)`.
- `earlier`: older runs, newest first, numbered from 1 = oldest. `endedStep` is the last reached node's name.
- The table has columns `Attempt`, `Step`, `Status`, `Approver`, `Date`, `Days waiting` and `kind: 'journey'`. Rows are the latest attempt's steps, then one row per earlier attempt.
- Errors: SESSION_EXPIRED is rethrown. NO_ACCESS or a coded Salesforce rejection on the approval queries → NO_ACCESS. `readSteps` throwing SF_UNAVAILABLE is treated like `'refused'`, so the journey still answers.

- [ ] **Step 1: Write failing tests** in `agent/approvalJourney.test.ts`, with mocked `request` and `readSteps`:
  - A pending run with planned [A, B (conditional), C, D] and reached A approved, B pending (2 actors, work item 6 days old) gives steps done / pending (waitingDays 6, 2 actors, conditional) / not_reached / not_reached.
  - An approved run where C was never reached gives C `skipped`.
  - A rejected run, then a pending resubmission, gives `earlier: [{attempt:1,status:'Rejected',endedStep:<name>}]`, with the latest drawn.
  - `readSteps` 'refused' with no store entry gives `plannedKnown:false`, reached steps in time order, and the note. With a fresh store entry it gives the full order.
  - A duplicate label in planned steps never assigns one node twice.
  - A reached node missing from the plan is appended.
  - An access check returning 0 rows gives NO_DATA, and no ProcessInstance query was made.
  - No runs gives NO_DATA with the message above.
  - A blocked object (`Contact`) or bad id gives INVALID_TOOL_INPUT with 0 requests.
  - No request string contains `Comments`.
  - Names over 120 characters are cut.
  - In `agent/sfTools.test.ts`: `journey` counts exactly 1 call.
  - In `agent/agent.test.ts`:
    - `approval_journey` is in the tool list for technical and non-technical users;
    - `finish` returns `journey` when a picked table has kind 'journey';
    - the prompt contains the new TOOLS_GUIDE line.

- [ ] **Step 2: Run** `pnpm vitest run agent/`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - In sfTools, wire `readSteps` to `readApprovalSteps(ctx, cfg.sfApiVersion, …)`, timed and counted inside the same count-once wrapper (a sibling of `once`).
  - Create the store once per agent process from the settings directory.

- [ ] **Step 4: Run** `pnpm vitest run agent/ && pnpm tsc --noEmit && pnpm build:agent`. Expected: PASS, and the smoke check ok.

- [ ] **Step 5: Commit** `feat(agent): approval_journey tool for every user`

### Task 3: Carry the journey through the chat (server)

**Files:**
- Modify: `src/server/agentClient.ts`, `src/server/orchestrator.ts`, `src/server/answer/compose.ts`
- Test: `src/server/agentClient.test.ts`, `src/server/orchestrator.test.ts`, `src/server/answer/compose.test.ts`, `src/server/history/store.test.ts`

**Interfaces:**
- Consumes: Task 2's `Journey` shape.
- Produces: `Answer.journey?: Journey` (type exported from compose.ts, mirroring the agent's). It is optional and absent when not sent.

Rules:
- zod `journeySchema` mirrors `Journey`, with caps: steps max 15, earlier max 4, actors max 5, strings max 120.
- The `kind` enum gains `'journey'`. The result accepts optional `journey`.
- The orchestrator collects `{ journey, refs }` like `diagrams`. `withNotes` attaches the first journey whose refs are in the answer's records. It is never added to tool messages.
- `buildRecords`: tables with `kind === 'journey'` get idColumn -1.

- [ ] **Step 1: Write failing tests**:
  - schema accepts a valid journey and rejects 16 steps;
  - the journey is attached on both answer paths when its table is shown, and absent otherwise;
  - tool messages never contain `"journey"`;
  - `toContext` has no journey;
  - a journey table gives no context ids.
- [ ] **Step 2: Run** the four test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm vitest run src/server && pnpm tsc --noEmit`. Expected: PASS. The golden SHA tests are unchanged.
- [ ] **Step 5: Commit** `feat(chat): carry the approval journey to the answer`

### Task 4: Draw the journey (UI, new folder)

**Files:**
- Create: `src/components/chat/journey/journeyModel.ts`, `journeyModel.test.ts`, `JourneyView.tsx`, `JourneyView.test.tsx`, `journey.css`
- Modify: `src/components/chat/AnswerCard.tsx` (one render line plus an import), `messages/en.json`, `messages/id.json`, and the CSS entry point that loads chat styles. Import `journey.css` the same way other component CSS is loaded. If only glass.css is global, import it from JourneyView.

**Interfaces:**
- Consumes: `Answer.journey` (Task 3).
- Produces:
  - `toDisplay(j: Journey, now?: number)` returns `{ items: { key: string; name: string; statusKey: string; icon: '✓'|'✗'|'⏳'|'○'|'–'; tone: 'ok'|'fail'|'active'|'muted'; actors: string[]; dateIso: string | null; waitingDays: number | null; conditional: boolean }[]; earlier: { attempt; statusKey; endedStep; dateIso }[] }`
  - `<JourneyView journey={Journey} />`

Rules:
- Render an `<ol aria-label>` of steps.
  - Each `<li>` shows the icon (aria-hidden), the step name, a status label (text), actors, a date formatted with `Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' })`, "waiting N days" or "waiting since today", and "may be skipped" when conditional and not reached.
  - Connectors between steps are CSS only.
- Layout: a row on wide containers, a column under 520px, using a container query on `.c-journey`.
- Tones: ok → `var(--ok-text)`, fail → `var(--fail-text)`, active → the existing accent token, muted → the existing muted text token. No hex values: the no-hex test applies.
- Skipped and not-reached steps get dashed connectors.
- Earlier attempts go above the row as small muted lines, e.g. "Attempt 1: rejected at Pricing · 2 Dec".
- When `plannedKnown` is false, show a muted line: "Showing steps taken so far; planned steps are not readable with your access."
- i18n keys under `chat.journey`: `title`, `status.done|rejected|pending|removed|skipped|not_reached`, `maySkip`, `waitingDays` (ICU plural), `waitingToday`, `attempt`, `plannedUnknown`. Both languages, with key parity.
- AnswerCard: `{answer.journey && <JourneyView journey={answer.journey} />}` above the record tables.

- [ ] **Step 1: Write failing tests**:
  - toDisplay maps each status to its icon and tone, and gives waiting text only for pending;
  - JourneyView renders an `<ol>` with one `<li>` per step, status text present (not icon-only), "may be skipped" on a conditional not-reached step, earlier attempts above, and the plannedUnknown line;
  - AnswerCard renders JourneyView only when `journey` is present;
  - messages parity passes.
- [ ] **Step 2: Run** `pnpm vitest run src/components messages`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the full `pnpm vitest run`, `pnpm tsc --noEmit` and `pnpm build:agent`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(chat): draw the approval journey`

### Task 5: Deploy and live check (controller)

- [ ] Deploy with the user-approved deploy command (push main, archive, build, restart both services, health checks).
- [ ] Live probe, counts and statuses only: for one pending quote, one rejected-then-resubmitted quote and one never submitted, print step count, statuses, plannedKnown and calls used. Never print names.
- [ ] Ask the user to ask the journey question and look at the drawing on desktop and phone.
