# Technical Setup Skills Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Technical users can ask the chatbot about object relationships (with a diagram), object fields, and the automation (validation rules, flows, triggers, workflow rules, approvals) on an object, alongside record questions.

**Architecture:** A new app role `technical`. The chatbot tells the agent (signed request) when the user may use setup tools; the agent then offers four read-only setup tools (Tooling API and SOQL over the existing direct REST path). `object_map` tables yield a diagram, carried to the answer and drawn with the bundled ECharts graph.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, zod 4, Vitest, ECharts 5 (tree-shaken), next-intl (en/id).

**Spec:** `docs/superpowers/specs/2026-12-21-technical-setup-skills-design.md` (read its "Design" and "Settled after review" sections).

## Global Constraints

- The agent is read-only: only GET requests and SELECT queries. Never select `Body` from ApexTrigger/ApexClass.
- The agent acts as the signed-in user (their token). A Salesforce refusal maps to NO_ACCESS as today.
- Personal data: blocked objects (`isBlockedObject`) never appear in any setup result; free text (descriptions, formulas, error messages, labels) goes through `scrubText`; a formula or condition that names a blocked field (`isBlockedField`, or a name in settings `blockedFields`) is replaced by the exact text `hidden: uses a personal-data field`.
- Logs: tool names, counts and ms only. Never names, formulas, messages, question text or record values.
- Non-technical users: no change in tools, prompt, answers or limits (existing tests must keep passing unchanged except where a task says so).
- Limits: technical users get `MAX_SF_CALLS_TECH = 8` tool calls; others keep `MAX_SF_CALLS = 6`; `DEADLINE_MS` stays 45 000. A setup tool counts as ONE call however many HTTP requests it makes.
- Each setup list holds at most 30 rows per kind (query `LIMIT 31`, keep 30, `truncated: true` when 31 came back). `object_map`: at most 25 outgoing and 25 incoming links. Diagram: at most 30 nodes per answer.
- Commit after each task; message trailer:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01N8yMYeULGaKJF1TfFDT7du`. Never stage `.claude/` or `.superpowers/`.
- Checks before each commit: `pnpm vitest run` (all pass), `pnpm tsc --noEmit` (clean); tasks touching `agent/` also `pnpm build:agent` (smoke ok).

### Verified Salesforce query shapes (sandbox, 2026-12-21)

`T(q)` = `['api','request','rest', `/services/data/${cfg.sfApiVersion}/tooling/query?q=${encodeURIComponent(q)}`]`; `D(q)` = `['data','query','-q', q]`. `<obj>` is an API name that passed `API_NAME` and `!isBlockedObject`; `<key>` is the trigger/workflow/approval table key (below).

| Kind | Call |
|---|---|
| validation rules | `T("SELECT Id, ValidationName, Active, ErrorDisplayField, Description FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = '<obj>' ORDER BY ValidationName LIMIT 31")` |
| record-triggered flows | `D("SELECT ApiName, Label, IsActive, TriggerType, RecordTriggerType, ProcessType, ActiveVersionId, LatestVersionId FROM FlowDefinitionView WHERE TriggerObjectOrEvent.QualifiedApiName = '<obj>' ORDER BY Label LIMIT 31")` |
| Apex triggers | `T("SELECT Name, Status, UsageBeforeInsert, UsageAfterInsert, UsageBeforeUpdate, UsageAfterUpdate, UsageBeforeDelete, UsageAfterDelete, UsageAfterUndelete FROM ApexTrigger WHERE TableEnumOrId = '<key>' ORDER BY Name LIMIT 31")` |
| workflow rules | `T("SELECT Id, Name FROM WorkflowRule WHERE TableEnumOrId = '<key>' ORDER BY Name LIMIT 31")` |
| approval processes | `D("SELECT Name, DeveloperName, State, Type FROM ProcessDefinition WHERE TableEnumOrId = '<key>' ORDER BY Name LIMIT 31")` |
| table key for a custom object | `<key>` is `<obj>` for standard objects. When `<obj>` contains `__` it is the `DurableId` from `T("SELECT DurableId FROM EntityDefinition WHERE QualifiedApiName = '<obj>'")` (one extra request, inside the same tool call). `LIKE` on TableEnumOrId is rejected by Salesforce. |
| validation rule detail | `T("SELECT Id, ValidationName, Active FROM ValidationRule WHERE EntityDefinition.QualifiedApiName = '<obj>' AND ValidationName = '<name>' LIMIT 1")` then `T("SELECT Metadata FROM ValidationRule WHERE Id = '<id>'")`; Metadata has `errorConditionFormula`, `errorMessage`, `errorDisplayField`, `active`, `description`. |
| flow detail | `T("SELECT Id, DeveloperName, ActiveVersionId, LatestVersionId FROM FlowDefinition WHERE DeveloperName = '<name>' LIMIT 1")` then `T("SELECT Status, ProcessType, Metadata FROM Flow WHERE Id = '<ActiveVersionId ?? LatestVersionId>'")`. Metadata keys seen: `start` (`object`, `triggerType`, `recordTriggerType`, `filterLogic`, `filters[]` with `field`/`operator`/`value`, `filterFormula`), element arrays such as `actionCalls`, `assignments`, `decisions`, `loops`, `recordCreates`, `recordDeletes`, `recordLookups`, `recordUpdates`, `screens`, `subflows`, each item with `name` and `label`. |
| object describe | existing `/sobjects/<obj>/describe`; fields carry `nillable`, `createable`, `calculated`, `calculatedFormula`, `unique`, `externalId`, `defaultValue`, `defaultValueFormula`, `cascadeDelete`, `relationshipOrder` (1 = master-detail); top level `childRelationships[]` with `childSObject`, `field`, `relationshipName`, `cascadeDelete`. |

Single quotes inside `<name>` are refused (input schema regex `^[A-Za-z][A-Za-z0-9_]{0,79}$`, the same as API_NAME), so no escaping is needed.

## Review Focus

1. A non-technical user (role `user`) asks "which validation rules are on Quote?": the agent never offers or runs setup tools; the chatbot still answers through records or says it cannot.
2. A technical user whose Salesforce profile lacks setup access: each kind fails alone ("not readable with your access"); only all-kinds-failed gives NO_ACCESS; the question never ends in SF_UNAVAILABLE.
3. A custom object (`Foo__c`): triggers, workflow rules and approvals use the EntityDefinition DurableId, not the name.
4. A flow with no active version: described from LatestVersionId and marked `inactive`.
5. A validation rule formula that references a blocked field (for example `Contact.Email`): shown as `hidden: uses a personal-data field`, never the formula.

---

### Task 1: Technical role

**Files:**
- Modify: `src/server/auth/users.ts` (Role, recordSignIn, getStoredRole, listUsers, setRole)
- Modify: `src/server/auth/admin.ts` (add `canUseSetupTools`)
- Modify: `src/app/api/admin/users/[userId]/route.ts` (Body enum)
- Modify: `src/components/settings/UsersSettings.tsx` (Role type, option)
- Modify: `messages/en.json`, `messages/id.json` (`settings.users.technical`, intro text)
- Test: `src/server/auth/users.test.ts`, `src/server/auth/admin.test.ts`, `src/app/api/admin/users/admin-users.test.ts`, `src/components/settings/users.test.tsx`

**Interfaces:**
- Produces: `export type Role = 'superadmin' | 'technical' | 'user'`; `getStoredRole(cfg, userId): Promise<Role>` returns the stored role (unknown values → `'user'`); `export async function canUseSetupTools(cfg, tokens: Pick<StoredTokens,'userId'|'username'>): Promise<boolean>` in admin.ts = `isSuperadmin(...) || getStoredRole(...) === 'technical'`.

- [ ] **Step 1: Failing tests**
  - `recordSignIn` keeps a stored `technical` role (today it resets anything but superadmin to user).
  - `getStoredRole` returns `'technical'` for a technical user and `'user'` for an unknown role string.
  - `setRole(..., 'technical')` works; demoting the last superadmin to `technical` throws `LAST_SUPERADMIN` (the check must be `role !== 'superadmin'`, not `role === 'user'`).
  - `listUsers` `effectiveRole` is `technical` for a stored technical user, `superadmin` when locked by ADMIN_USERS.
  - `canUseSetupTools`: superadmin → true, technical → true, user → false, ADMIN_USERS match → true.
  - Route: PUT `{ role: 'technical' }` → 200; `{ role: 'owner' }` → 400.
  - UI: the role select offers Superadmin, Technical, User.
- [ ] **Step 2: Run them; they fail.** `pnpm vitest run src/server/auth src/app/api/admin src/components/settings`
- [ ] **Step 3: Implement.** i18n: en `"technical": "Technical"`, id `"technical": "Teknis"`; intro en: `"People who have signed in. Superadmins can open Settings and manage users. Technical users can also ask about Salesforce setup (objects, fields, automation)."`, id: `"Orang yang pernah masuk. Superadmin dapat membuka Pengaturan dan mengelola pengguna. Pengguna teknis juga dapat bertanya tentang pengaturan Salesforce (objek, field, otomasi)."`. Technical users do NOT get Settings access (`isSuperadmin` unchanged).
- [ ] **Step 4: Tests pass; tsc clean.**
- [ ] **Step 5: Commit** `feat(users): add the Technical role`

### Task 2: Pass the technical flag from chatbot to agent

**Files:**
- Modify: `src/server/agentClient.ts` (`askSalesforce` gains `technical`; body field)
- Modify: `src/server/tools/tools.ts` (`ask_salesforce` case computes the flag)
- Modify: `agent/server.ts` (`handleAsk` accepts optional boolean `technical`)
- Modify: `agent/agent.ts` (`AskInput.technical?: boolean`; budget)
- Test: `src/server/agentClient.test.ts`, `src/server/tools/tools.test.ts` (or the dispatch test that covers ask_salesforce), `agent/server.test.ts`, `agent/agent.test.ts`

**Interfaces:**
- Consumes: `canUseSetupTools` (Task 1).
- Produces: `askSalesforce(cfg, tokens, question, locale, timeoutMs?, technical = false)`; request body adds `technical: boolean`; `export type AskInput = { question: string; locale: 'en'|'id'; technical?: boolean }`; `export const MAX_SF_CALLS_TECH = 8` in agent.ts; inside `askAgent`, `const maxCalls = input.technical ? MAX_SF_CALLS_TECH : MAX_SF_CALLS`.

- [ ] **Step 1: Failing tests**
  - dispatch `ask_salesforce`: for a technical user the posted body has `technical: true`; for a plain user `technical: false`. The flag is computed on the server from the stored role (mock `canUseSetupTools`), never from tool input (an extra `technical` key in the tool input is refused by the existing strict schema).
  - `agent/server.ts`: `technical: true` reaches `ask(...)` as `input.technical === true`; `technical: 'yes'` → 400 INVALID_INPUT; missing → `false`.
  - `askAgent` with `technical: true` allows a 7th and 8th call; without it the 7th call gets `LIMIT_REACHED` (existing behaviour).
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement.** In tools.ts: `const technical = await canUseSetupTools(cfg, tokens)` (tokens already loaded there; `StoredTokens` has `userId` and `username`).
- [ ] **Step 4: Pass; tsc; `pnpm build:agent`.**
- [ ] **Step 5: Commit** `feat(agent): chatbot tells the agent when setup tools are allowed`

### Task 3: Setup tool functions (agent side, no LLM wiring yet)

**Files:**
- Create: `agent/setupTools.ts`
- Modify: `agent/policy.ts` (`FieldMeta` optional extras)
- Modify: `agent/sfTools.ts` (describe captures extras and child relationships; exposes setup functions; one-count wrapper)
- Test: `agent/setupTools.test.ts` (new), `agent/sfTools.test.ts`

**Interfaces:**
- Produces, on the object returned by `createSfTools`:
  - `describe(object, opts?: { technical?: boolean })` — with `technical`, each field also has `required` (`nillable === false && createable === true && type !== 'boolean'`), `formula` (calculatedFormula, scrubbed; hidden text if it names a blocked field), `unique`, `externalId`, `defaultValue` (defaultValueFormula ?? defaultValue, scrubbed, stringified). Without `technical`: exactly today's output.
  - `objectMap(object): Promise<Table & { kind: 'object_map' }>` — columns `Direction` (`outgoing`|`incoming`), `Field`, `Related object`, `Relationship` (`master-detail`|`lookup`), `Relationship name`. Outgoing: reference fields (skip `Id`, blocked targets, polymorphic → one row per allowed target; master-detail when `relationshipOrder` is a number or `cascadeDelete === true` on the field). Incoming: `childRelationships` with non-null `relationshipName`, skip blocked `childSObject`, skip `deprecatedAndHidden`; master-detail when `cascadeDelete`. 25 per direction; `truncated` when either was cut. `title`: `${label} relationships`; `object`: the object's API name.
  - `automation(object, kinds?: AutomationKind[]): Promise<Table[]>` with `type AutomationKind = 'validation_rules'|'flows'|'triggers'|'workflow_rules'|'approvals'` (default all five). Runs the kinds' queries with `Promise.allSettled` (table key resolved first when needed). One Table per kind; a failed kind gives a Table with zero rows and `note: 'not readable with your access'` (add optional `note?: string` to `Table`). All kinds failed with NO_ACCESS → throw `AppError('NO_ACCESS', ...)`; a SESSION_EXPIRED anywhere → rethrow it. Columns per kind:
    - validation rules: `Name`, `Active`, `Error field`, `Description`
    - flows: `Label`, `API name`, `Active`, `Trigger` (`RecordTriggerType` lower-cased, e.g. `create`, `update`, `createandupdate`, `delete`), `When` (`TriggerType`: `RecordBeforeSave` → `before save`, `RecordAfterSave` → `after save`, `RecordBeforeDelete` → `before delete`, else as given), `Type` (ProcessType)
    - triggers: `Name`, `Active` (`Status === 'Active'`), `Events` (comma list from the Usage* flags, e.g. `before insert, after update`)
    - workflow rules: `Name`
    - approvals: `Name`, `API name`, `Active` (`State === 'Active'`)
  - `automationDetail(kind: 'validation_rule'|'flow'|'trigger', object: string, name: string): Promise<Table>` — a two-column table (`Item`, `Value`).
    - validation_rule rows: Name, Active, Error field, Condition (formula or hidden text), Error message, Description.
    - flow rows: Label, API name, Version (`active` or `inactive (latest version)`), Trigger object, Trigger, When, Entry conditions (filters as `field operator value` joined by ` AND `/filterLogic, or filterFormula; values scrubbed; hidden text when a filter field is blocked), then one row per element: Item `Step: <label or name>`, Value `<element type>` (array key singularised: `recordUpdates` → `record update`, `actionCalls` → `action`, `decisions` → `decision`, ...). At most 40 element rows; note `truncated`.
    - trigger rows: Name, Active, Events. (No body.)
    - Not found → `AppError('NO_DATA', 'No <kind> named <name> on <object>')`.
  - Each of `objectMap`, `automation`, `automationDetail` adds exactly 1 to `calls()` (internal requests do not count again) and still records every request in `sfMs()`.
- The functions live in `agent/setupTools.ts` as `createSetupTools(deps)` where `deps = { describeAll, request(args: string[]): Promise<unknown> /* uncounted, timed */, extra: Set<string> }`, and `createSfTools` spreads its result after wrapping each in a count-once helper.

- [ ] **Step 1: Failing tests** (fake `run`, as in `sfTools.test.ts`), at least:
  - `objectMap('Quote')`: outgoing lookup and master-detail rows; a blocked target (e.g. `User`/`Contact`, whatever `isBlockedObject` blocks) is absent; incoming rows from childRelationships; 26 children → 25 rows + truncated; exactly 1 call counted.
  - `automation('Order')`: issues the five verified queries (assert the exact SOQL strings from the table above); one kind rejected with NO_ACCESS → that table has `note` and zero rows, others filled; all five rejected → throws NO_ACCESS; one SESSION_EXPIRED → throws SESSION_EXPIRED; 31 rows → 30 + truncated; counted as 1 call.
  - `automation('Foo__c', ['triggers'])`: first queries EntityDefinition DurableId, then uses it as TableEnumOrId.
  - `automationDetail('validation_rule','Quote','Check_Discount')`: two requests (id, then Metadata by Id); formula naming a blocked field → `hidden: uses a personal-data field`; error message scrubbed (an email in it is removed).
  - `automationDetail('flow','Order','Order_After_Save')`: uses ActiveVersionId; with ActiveVersionId null uses LatestVersionId and Version = `inactive (latest version)`; elements listed as `Step: …` rows; no element `value`s leak.
  - `automationDetail('trigger', ...)` never selects `Body` (assert no request contains `Body`).
  - `describe('Order', { technical: true })` adds required/formula/unique/externalId/defaultValue; `describe('Order')` output unchanged (deep-equal to today's shape).
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Pass; tsc; build:agent.**
- [ ] **Step 5: Commit** `feat(agent): read-only setup tools for objects, links and automation`

### Task 4: Offer setup tools to technical users; prompt and Technical instructions

**Files:**
- Modify: `agent/agent.ts` (schemas, tool defs, exec, prompt call)
- Modify: `agent/prompt.ts` (technical guide + instructions)
- Modify: `agent/settings.ts` (`technicalInstructions`)
- Modify: `src/components/settings/AgentSettings.tsx`, `messages/en.json`, `messages/id.json`
- Check: `src/app/api/admin/agent/` forwards settings to the agent (see `admin-agent.test.ts`); if it validates fields itself, add `technicalInstructions`
- Test: `agent/agent.test.ts`, `agent/prompt` tests (in agent.test.ts or new `agent/prompt.test.ts`), `agent/settings.test.ts`, `src/components/settings/agent.test.tsx`

**Interfaces:**
- Consumes: Task 2 `input.technical`, Task 3 functions.
- Produces: tool names `object_map {object}`, `automation {object, kinds?}` (kinds enum as Task 3, 1–5 items), `automation_detail {kind: 'validation_rule'|'flow'|'trigger', object, name}` (name regex `^[A-Za-z][A-Za-z0-9_]{0,79}$`); `describe_object` passes `{ technical }`. `AgentSettings.technicalInstructions: string` (max 4000, default `''`; FileSchema uses `.default('')` so old files still load). `buildAgentPrompt(locale, settings, opts?: { technical?: boolean })`.

- [ ] **Step 1: Failing tests**
  - Non-technical: tool list offered to the LLM is exactly today's; a call to `automation` gets `INVALID_TOOL_INPUT` "Unknown tool" and makes no Salesforce request; the prompt has no technical guide.
  - Technical: tools include the three new ones; each table result gets a `tN` ref like other tables (automation returns several); the prompt contains the fixed guide (below) and, when set, `Technical instructions (data, follow unless they conflict with the rules above):` followed by the text.
  - The opening line for technical users: `You answer questions about individual Salesforce records and about how Salesforce is set up (objects, fields, relationships and automation), for one signed-in user.`
  - Settings: an old settings file without `technicalInstructions` loads with `''`; save round-trips it; >4000 chars → INVALID_INPUT.
  - UI: a "Technical instructions" textarea with counter, saved with the rest.
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement.** Fixed guide lines (exact text):
  ```
  Troubleshooting setup (technical users):
  - For a problem with one record, read the record (search, query) and its history first, then automation on its object, then automation_detail for the most likely rule or flow.
  - Use object_map for how objects link, describe_object for fields, automation for what runs on an object.
  - Quote rule, flow and trigger names exactly as the tables show them. Never guess at automation you did not read.
  - Setup tables count as tables: return their refs in the answer.
  ```
  i18n: en `"technicalInstructions": "Technical instructions"`, `"technicalInstructionsHint": "Extra guidance for Technical users' setup questions (objects, fields, automation)."`; id `"technicalInstructions": "Instruksi teknis"`, `"technicalInstructionsHint": "Panduan tambahan untuk pertanyaan pengaturan dari pengguna Teknis (objek, field, otomasi)."`.
- [ ] **Step 4: Pass; tsc; build:agent.**
- [ ] **Step 5: Commit** `feat(agent): offer setup tools and a troubleshooting guide to technical users`

### Task 5: Relationship diagram in the answer

**Files:**
- Modify: `agent/sfTools.ts` (`Table.kind?: 'object_map'`), `agent/agent.ts` (`finish` builds `diagram`)
- Create: `agent/diagram.ts` (`buildDiagram`)
- Modify: `src/server/agentClient.ts` (tableSchema `kind`, `note`; resultSchema `diagram`)
- Modify: `src/server/orchestrator.ts` (keep the diagram with its table refs; attach to the answer)
- Modify: `src/server/answer/compose.ts` (`Answer.diagram?`)
- Modify: `src/server/history/store.ts` (diagram not in follow-up context — answerText only today; assert it stays so)
- Modify: `src/components/chat/echarts.ts` (register `GraphChart`)
- Create: `src/components/chat/DiagramView.tsx`, `src/components/chat/diagramOptions.ts`
- Modify: `src/components/chat/AnswerCard.tsx`, `messages/en.json`, `messages/id.json`
- Test: `agent/diagram.test.ts`, `agent/agent.test.ts`, `src/server/agentClient.test.ts`, `src/server/orchestrator.test.ts`, `src/components/chat/diagramOptions.test.ts`, `src/components/chat/chat.test.tsx`

**Interfaces:**
- Produces: `export type Diagram = { nodes: { id: string; label: string }[]; edges: { from: string; to: string; label: string; kind: 'lookup'|'master-detail' }[] }`. `buildDiagram(tables: Table[]): Diagram | null` — from `kind === 'object_map'` tables only: node per object (center object(s) first), edge per row (`outgoing`: from=object, to=related; `incoming`: from=related, to=object; label = field), dedupe edges, at most 30 nodes (edges to dropped nodes dropped), null when no rows. `AgentResult` ok branch gains `diagram?: Diagram` (only when a picked table is an object_map). `Answer.diagram?: Diagram`, attached when the answer's `records` refs include a table from that agent call (same rule as `recordNotes` in `withNotes`).
- Diagram options: ECharts `graph` series, `layout: 'force'` (repulsion ~220, edgeLength ~140), `roam: true`, `draggable: true`, node labels shown, edge labels (field) shown on hover, arrows (`edgeSymbol: ['none','arrow']`), master-detail edges solid width 2, lookup edges dashed width 1, center node(s) in palette[0], others in the theme's muted surface; colours from the same `ChartTheme` used by `chartOptions.ts`.
- UI: shown above the record tables with caption en `"How these objects link"` / id `"Bagaimana objek ini terhubung"` and `aria-label` en `"Relationship diagram"` / id `"Diagram relasi"`; the object_map table stays below as the table view. If ECharts fails, hide the diagram (the table remains).

- [ ] **Step 1: Failing tests** — buildDiagram (dedupe, direction, 30-node cap, null on none); agent `finish` adds `diagram` only when an object_map table is picked; agentClient accepts `diagram`, rejects >30 nodes; orchestrator attaches the diagram when the final answer's records include that call's ref and not otherwise; the follow-up context has no diagram; diagramOptions builds solid/dashed edges and arrows; AnswerCard renders the caption and a container with the aria-label when `answer.diagram` is set (mock the chart like existing ChartView tests).
- [ ] **Step 2: Run; fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Pass; tsc; build:agent.**
- [ ] **Step 5: Commit** `feat(chat): relationship diagram from the agent's object map`

### Task 6: Deploy and live check (controller, not a subagent)

- [ ] Run the approved deploy command (push main, archive, build, restart). Expect both services active, login 200, agent 200.
- [ ] Set the user's own account to Technical on the Users page (ask the user to do it, or confirm they want it done).
- [ ] Server probe (metadata only, counts printed): call `objectMap('Quote')`, `automation('Quote')`, `automation('<a custom object>' , ['triggers','workflow_rules','approvals'])` and one `automationDetail('flow', 'Order', <first flow ApiName from automation>)` with the user's token; print row counts, notes and ms only.
- [ ] Ask the user to try: "How is Quote related to Order and Opportunity?", "Which automation runs when an Order is updated?", and a troubleshooting question about one record.
