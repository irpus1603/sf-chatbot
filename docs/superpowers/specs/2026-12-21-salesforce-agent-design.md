# Salesforce agent (headless) — design

Date: 2026-12-21. Status: for the user's approval.

## Intent

Leadership users want to ask record-level questions in the chatbot, such as "what is the status of this order", "what is the latest update on it" and "who is the sales PIC for this customer". Today the chatbot answers from curated Reports plus a narrow record lookup (an admin allow-list of objects and fields; production allows one object, and linked fields such as `Owner.Name` cannot be read).

The user wants a **separate headless agent** that fetches any information in Salesforce that the signed-in person's own account can see. Its instructions and rules are editable from the chatbot's Skills page. The chatbot is its only caller.

## Goals

- Answer record questions about any object the signed-in person can read: find records, follow linked fields (owner name, account name), and read field history.
- Act strictly as the signed-in person. Salesforce sharing, object and field permissions decide what is visible.
- Let admins tune the agent's instructions and rules on the Skills page without a deploy.
- Replace the chatbot's `lookup_records` tool and its object allow-list with one tool that asks the agent.

## Non-goals

- Any write to Salesforce (create, update, delete, Apex, flows).
- Callers other than this chatbot. There is no public address and no separate sign-in.
- Totals, sums, revenue or other business figures. These stay in Reports.
- Chatter feeds, files and attachments (possible later).

## Anti-goals (a failure even if it works)

- Showing customer personal data. This is an organization rule: "Never use customer PII on the response."
- Seeing more than the person's own account could see in Salesforce.
- A leadership answer whose figures did not come from a Report.
- Question text, record values, filter values or tokens appearing in logs.

## Approaches considered

1. **Separate private service on the same server (chosen by the user).** A second Node process in this repo, listening only on 127.0.0.1. The chatbot calls it locally with a shared secret and the person's Salesforce session. Nothing new is exposed. There is one more service to run.
2. Same as 1, public behind Caddy. Rejected: it only helps outside callers, and the user said there are none.
3. A separate repo. Rejected: it duplicates the Salesforce sign-in, the LLM provider code and the deploy for a single caller.

## How it works

### Process and deploy

- The code lives in this repo under `agent/` (entry point plus agent-only modules). It reuses `src/server/llm`, `src/server/sf/cli.ts`, `src/server/crypto.ts` and `src/server/config.ts` rather than copying them.
- It is built as a small esbuild bundle in the build step (the shared modules use `@/` imports). It needs its own config loader: `TOKEN_ENC_KEY`, `DATA_DIR`, `AGENT_SECRET`, `AGENT_PORT`, the sf settings; not `SESSION_SECRET`. `sfHomeDir` gets a root parameter so the agent's homes sit under `DATA_DIR/agent/sf`. Note: the agent holds the master encryption key, because it opens the sealed LLM key. *(Builder-check calls.)*
- It runs as a plain Node HTTP server (no Next.js), as user `sfchatbot`, under a new systemd unit `deploy/sf-agent.service`, modelled on `sf-chatbot.service` (same hardening, same `EnvironmentFile=/opt/sf-chatbot/.env`).
- It listens on `127.0.0.1` only. The port is configured by `AGENT_PORT`. Before taking a port on the server, check that it is free and ask the user if it is not (standing server rule). The chatbot finds the agent through `AGENT_URL` (default `http://127.0.0.1:<AGENT_PORT>`).
- No Caddy change.
- Data: `DATA_DIR/agent/` holds the agent's settings file and the agent's own per-user sf CLI homes. The homes are separate from the chatbot's, because the per-user queue in `cli.ts` only works inside one process.

### Calling the agent (chatbot → agent)

- `POST /v1/ask` with header `Authorization: Bearer <AGENT_SECRET>`. `AGENT_SECRET` is a new random value in `/opt/sf-chatbot/.env`, read by both services and compared in constant time. A missing or wrong secret returns 401 with no detail.
- Body: `{ userId, instanceUrl, accessToken, locale: 'en'|'id', question }`.
  - `question` is a standalone question written by the chatbot's LLM (it resolves "this order" from the conversation). The chat history is never sent.
  - Body cap 16 KB; `question` cap 1,000 characters.
- The agent accepts `instanceUrl` only when its host is the configured Salesforce host (`SF_LOGIN_URL`'s My Domain); anything else is `INVALID_INPUT`, so a token is never sent to another host. *(Builder-check call.)*
- The agent does not trust `userId` for isolation: it keys its sf CLI home and caches by the Salesforce user id it reads for that token (cached by a hash of the token). Whoever holds `AGENT_SECRET` is trusted to send a real session; only the chatbot has it. *(Builder-check call.)*
- The agent never stores tokens. If Salesforce reports an expired session, the agent returns `SESSION_EXPIRED`; the chatbot refreshes the token with its existing `withRefresh` and retries once.
- Response:
  ```
  { ok: true, answer: string, tables: [{ title, object, columns: [{ field, label, type }], rows, truncated }], sources: [{ object, fields }] }
  { ok: false, code: 'SESSION_EXPIRED'|'NO_ACCESS'|'NOT_FOUND'|'TIMEOUT'|'LLM_ERROR'|'SF_UNAVAILABLE'|'INVALID_INPUT' }
  ```
- Admin endpoints (same secret, plus `actorUserId` in the body, which the chatbot checks is an admin before calling): `GET /v1/settings` and `PUT /v1/settings`.
- `GET /healthz` returns 200 with no detail (for checks after deploy).

### Inside the agent

An LLM loop using the model already selected in the chatbot's LLM settings. The agent reads the same sealed settings file (both services share `DATA_DIR` and the key). Tools available to its LLM, all read-only:

| Tool | Does | Salesforce call |
|---|---|---|
| `find_objects(text)` | Lists objects whose name or label matches, that the person can query | describe global (cached 10 min per user) |
| `describe_object(object)` | Readable fields: name, label, type, references, filterable/sortable. Blocked fields are removed. | sobject describe (cached 10 min per user) |
| `search(text, objects?)` | Finds records by a number or name across objects | SOSL `FIND`, at most 5 objects, 10 rows each |
| `query(soql)` | Runs one SELECT | `sf data query` |
| `history(object, recordId)` | Field changes for one record, newest first | the object's History object, at most 20 rows |

**Query validation (in code, before anything is sent):**
- One `SELECT` statement. No semicolons, no aggregate functions (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`), no `GROUP BY`, no `TYPEOF`, no `FOR UPDATE`/`FOR VIEW`/`FOR REFERENCE`.
- Every selected, filtered and sorted field, including relationship paths up to 2 hops (for example `Account.Owner.Name`), must exist in the describe and must not be blocked. Each hop's target object is checked against the blocked objects as well. Polymorphic fields (`WhoId`, `WhatId` and similar) cannot be followed. SOSL never searches a blocked object. *(Builder-check call.)*
- The structured input extends today's `buildSoql`/`LookupInput` in `records.ts` (adds relationship paths) instead of a new parser. *(Builder-check call.)*
- `LIMIT` is forced to at most 50 (added if missing).

**Limits per question:** 8 LLM turns, 6 Salesforce calls, 45 s overall. Calls for one user run one at a time.

### Personal-data block (fixed in code)

A field is removed from describes, rejected in queries and stripped from results if any of these holds:
- Its type is `email`, `phone` or `encryptedstring`; or it is part of an address compound (Street, City, PostalCode, State, Country, Latitude, Longitude, and the compound `*Address` fields).
- Its API name or label matches the fixed pattern list. It covers maiden name, birth date or place, gender, religion, national ID / NIK / KTP, passport, tax ID / NPWP, ID number, ID reference, card number, bank account, salary, personal email, mobile, home phone and fax. The builder owns the exact regex and tests it against the sandbox's Account fields, for example `CPQ_Mother_Maiden_Name__c`, `CPQ_Customer_Id_Number__c` and `SFA_License_Number__c` (label "ID Reference").
- It is on the admin's extra blocked-fields list (see Settings). Admins can add to the block but never remove the fixed part.

- History rows (`history` tool) for a blocked field are dropped, including their old and new values.
- Its type is `textarea` (including rich text and long text areas). This is the user's decision, see Decisions.
- Before returning, the answer text is also scanned for email addresses and phone numbers; any match is removed. *(Builder-check call.)*

These objects are blocked entirely because they describe individual people who are customers: `Contact`, `Lead`, `Individual`, `ContactPointEmail`, `ContactPointPhone`, `ContactPointAddress`, and Person Account fields (`Person*`).

`User` is allowed, but only for `Id`, `Name`, `Title`, `Department` and `IsActive`, so the agent can name a sales PIC (an employee, not a customer).

### Figures and the answer text

Record-level values (an order's amount, a quote's discount) may appear in the result tables, as with today's record lookup. What stays in Reports is anything computed across records: totals, sums, counts, averages, trends.

- The agent's `answer` text may name records (order number, account name, status, dates, owner name) but must not write values from currency, percent or number fields. Those appear only in `tables`.
- The agent checks this in code. Any number in `answer` that equals a value from a currency, percent or number cell in the rows is rejected; the agent asks its LLM once to rewrite, then drops the text and returns tables only.
- There are no aggregate queries (see validation), so the agent never produces totals.

### Chatbot changes

- The chatbot calls `ask_salesforce` inside its existing `withRefresh`; the agent's `SESSION_EXPIRED` becomes the same `AppError` code. The chatbot's call timeout is 60 s, inside its 120 s turn deadline. The orchestrator's lookup limits and ordering rules (`MAX_LOOKUPS`, `ranAny`, final-phase refusal, `lookupEnabled`) carry over to the new tool and are re-tested.
- `lookup_records` and the object allow-list ("Record lookup" on the Reports settings page) are removed in the last step, after the agent is deployed and its personal-data tests pass. A new chatbot tool, `ask_salesforce(question)`, takes its place, at most 3 calls per answer, with refs q1..q3 as today. Its result tables are shown with the existing record-table UI; `{{count@qN}}` keeps working on the rows returned.
- The chatbot's prompt says: use Reports for totals and trends, and use `ask_salesforce` for specific records, people and status.
- The chatbot shows the agent's `answer` text under the tables, labelled as coming from records, after its own text-safety checks (the numbers rule above).
- If the agent is down or times out, the chatbot says record details are unavailable right now. Report answers still work.
- The `finding` progress step covers `ask_salesforce` as well.

### Skills page: "Salesforce agent" section (admins only)

- **Instructions:** one text box, at most 4,000 characters, added to the agent's system prompt.
- **Rules:** up to 30 entries, each with a name (at most 80 characters) and text (at most 500), for example "PO means Order Reference Number on Order" or "Sales PIC = Account Owner".
- **Extra blocked fields:** up to 100 `Object.Field` entries.
- The page saves through the chatbot's admin API, which calls the agent's `PUT /v1/settings`. The agent validates and stores `DATA_DIR/agent/settings.json` (write to a temp file, then rename). A corrupt file is reported as an error and never treated as empty, so a save cannot wipe other entries.
- The agent's settings are a separate store behind the agent's API, shown in a new section of the Skills page; they are not catalog skills (those need a Report and have other limits). Writes are serialised inside the agent.
- Saved text is treated as data in the prompt. The fixed safeguards (read-only, acting as the person, personal-data block, limits) sit above it and are stated as overriding it.

### Logging

The same rule as the chatbot: log the object names used, the count of calls and rows, durations, error codes and the admin user id for settings changes. Never log the question, the SOQL text, filter values, record values or tokens.

## Constraints

- Next.js 16.5 for the chatbot (read `node_modules/next/dist/docs` before changing it). Plain Node for the agent.
- sf CLI for Salesforce calls, as in the rest of the app.
- English and Indonesian UI strings (next-intl).
- On the server: add only the new unit and the new env values. Change nothing already running except the chatbot's own deploy.
- Never put an LLM key or secret on a command line.

## Left to the builder

- SOQL parser vs structured query input (structured preferred).
- The exact personal-data regex, tested against the sandbox describes.
- How the agent is started in production (tsx, or a small esbuild bundle in the build step).
- Port number, after checking the server (3100 and 3110 are taken).

## Starting rules (seeded on the Skills page, editable)

- **PO** (user's answer, 2026-12-21): a number the user calls "PO" or "order" can be the Order Number, the Order Reference Number or the PO Number. Match it against all three on Order (`OrderNumber`, `OrderReferenceNumber`, `PoNumber`), and also the Quote's `vlocity_cmt__PoNumber__c`. If more than one record matches, show them all and say which field matched.

## Decisions (user, 2026-12-21)

- Free-text fields (`textarea`, rich text, long text) are blocked like personal fields, so they never reach the LLM or the answer. "Latest update" comes from status and date fields and from field history (history rows for blocked fields are dropped).
- The agent uses the same LLM selection as the chatbot. Record-level data therefore goes to the provider chosen in Settings (DeepSeek at the time of writing).
