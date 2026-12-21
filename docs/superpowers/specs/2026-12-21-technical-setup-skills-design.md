# Technical setup skills: ERD, data objects and workflows

Date: 2026-12-21. Status: draft for approval.

## Why

Technical users (admins, developers, support) troubleshoot the Salesforce CPQ service: "why is this Order
stuck at Draft?", "which automation changes Status?", "how does Quote link to Order?". Today the agent only
reads records. These questions need the org's setup as well: how objects link, what fields exist, and which
validation rules, flows, triggers, workflow rules and approval processes act on an object. Ideally both come
together in one answer (the record and the automation behind it).

## Goals

- Technical users can ask about object relationships (an ERD), object fields, and automation on an object,
  in the same chat, alongside record questions.
- Relationship answers can show a diagram (objects as boxes, links as lines).
- Answers point at the exact rule or flow, with its condition and error message where Salesforce exposes it.

## Non-goals

- No changes to Salesforce, ever (the agent stays read-only).
- No Apex code bodies, and no flow internals beyond names, types, trigger and entry conditions.
- No approval process entry criteria or steps (not readable by query; would need the Metadata API).
- Not for leadership or sales users; their chat behaves as today.

## Anti-goals

- A non-technical user getting setup answers, or setup tools showing personal data.
- The AI guessing at automation it did not read. Every claim comes from a tool result.

## Facts checked (2026-12-21, user's sandbox account)

Tooling API reads work for this account (it has setup read access): ValidationRule 346, FlowDefinition 241,
Flow versions 679, ApexTrigger 420, WorkflowRule 35, CustomField on Order 144; FlowDefinitionView (active)
254 and ProcessDefinition 37 by plain SOQL. 60–280 ms per call over direct REST.

## Approaches

- **A. Read-only setup tools in the existing agent (chosen by the user).** One agent, one question can mix
  records and setup. Tools offered only to users with a Technical role.
- B. A separate technical agent service. Clean separation, but duplicates the agent and splits mixed questions.
- C. An admin-refreshed snapshot of the setup. Works without Salesforce setup access, but goes stale, cannot
  combine with a record, and the snapshot itself needs protecting.

## Design

### Who gets it

- Add role `technical` to the app's user roles (`superadmin | technical | user`). Superadmins assign it on the
  Users page. Superadmins also get the setup tools. *(My call: admins troubleshoot too.)*
- The chatbot sends `technical: true` in its signed request to the agent (`/ask`, authenticated with
  AGENT_SECRET) only for those roles. The agent offers the setup tools only when the flag is set.
- Salesforce still decides: a user without setup read access gets NO_ACCESS, shown as "Your Salesforce
  account cannot read setup information."

### New agent tools (technical only)

All are GET queries through the existing direct REST path (`/services/data/vXX/tooling/query` or SOQL).
Each returns a normal agent table (with a ref), so answers, memory and record charts keep working.

1. `object_map(object)`: the object's links. Outgoing lookups/master-details (field, target object, type)
   from describe; incoming child relationships (child object, field, relationship name), at most 25 each.
   Blocked objects are left out. Also returns diagram data (below).
2. `describe_object` (existing) gains, for technical users only: required, formula text (calculated fields),
   unique/external id, and default value. Personal-data fields stay removed.
3. `automation(object, kinds?)`: what acts on an object. Kinds: validation rules (name, active, error field,
   description), record-triggered flows (label, API name, active, trigger: create/update/delete,
   before/after save), Apex triggers (name, active, events), workflow rules (name), approval processes
   (name, active). At most 30 rows per kind; says when more exist.
4. `automation_detail(kind, name)`: one item. Validation rule: condition formula and error message. Flow:
   active version's trigger type, entry conditions, and its elements as name + type (no values). Apex
   trigger: events and status only. Free text (formulas, messages, descriptions) passes through the existing
   personal-data scrubber.

### Diagram

- Agent results gain an optional `diagram: { nodes: {id, label}[]; edges: {from, to, label, kind}[] }`,
  at most 30 nodes, built only from `object_map` results (never invented by the AI).
- The chat shows it with the ECharts graph we already bundle (boxes and labelled arrows; master-detail
  drawn solid, lookup dashed), with a table view beside it.

### Prompt and Skills page

- Technical users' agent prompt adds a fixed troubleshooting guide: read the record and its history first,
  then automation on its object, then the detail of the likely rule; quote rule and flow names exactly.
- The Skills page agent section gains a "Technical instructions" box (admin-editable, like the existing
  agent instructions), added after the fixed guide.

### Limits, safety and logs

- Same budget and deadline as today (6 Salesforce calls, 45 s). *(My call; revisit after timing a test.)*
- The fixed safeguards still apply: read-only, act as the user, no personal data, no totals.
- Logs record tool names, counts and timings only, never names, formulas or messages.

## Settled after review (builder questions)

- **Transport:** Salesforce calls already go over direct REST (`runSf` → `sfDirect`, since ae43d0c);
  Tooling queries use `api request rest /services/data/vXX/tooling/query?q=...` through the same path.
- **Budget:** the budget counts tool calls, not HTTP requests. `automation` runs its kinds' queries in
  parallel inside one tool call; `automation_detail` for a flow does its 2–3 lookups (definition → active
  version id → metadata of that one row) inside one call. Technical users get 8 tool calls instead of 6;
  the 45 s deadline stays. *(My call: fits "record + history + automation + detail" with room to spare.)*
- **Flow without an active version:** describe the latest version and mark it inactive.
- **Partial results:** each kind in `automation` succeeds or fails on its own; a failed kind shows as
  "not readable with your access" while the others still show. Only when every kind fails does the tool
  return NO_ACCESS.
- **Role trust and storage:** roles stay in the existing users store (`src/server/auth/users.ts`, per
  Salesforce user id). The chatbot decides the role; the agent trusts `technical` in the AGENT_SECRET-signed
  request, as it already trusts the user id and token there. Existing users are unchanged (`user`).
- **Personal data:** blocked objects are left out of `object_map` and `automation` lists. In
  `automation_detail`, free text goes through `scrubText`, and a formula that names a blocked field is
  replaced by "hidden: uses a personal-data field". Field-level blocks in `describe_object` stay as today.
- **Diagram:** register ECharts `GraphChart` (small addition to the existing bundle). `diagram` travels in the
  agent result → chat answer, and is stored with the answer in history (sealed as today), so a reopened chat
  re-renders it. At most 30 nodes per answer; the diagram is stripped from follow-up memory (text only).

## Left to the builder

Exact Tooling fields per kind, table column order, and graph layout settings, as long as the above holds.
