# Approval journey — design

Date: 2026-12-22. Status: approved by the user (option A for shared step order).

## Intent

Users ask for the latest status of a record's approval, for example "latest status of the approval process for quote <name>". Today the chat can only answer with a table. The user wants to see the approval as a journey:

- which steps are done, and by whom and when;
- which step is in progress, and for how long;
- which steps are still to come.

This is a record question, so it is for every user, not only Technical users.

## Goals

- One question gives a drawn journey for the record's approval, with the table kept underneath.
- The latest attempt is drawn in full: done ✓, rejected ✗, in progress ⏳ (with days waiting), not reached ○.
- Steps that have conditions are marked "may be skipped".
- Earlier attempts (resubmissions) appear as one line each, for example "Attempt 1: rejected at Pricing, 2 Dec".
- Every step, name, date and status comes from Salesforce through the agent, never from the AI's wording.
- **Maintainability (the user's request):** the journey lives in its own new files on both sides. Existing files get only the small hook-ups.

## Non-goals

- Approving, rejecting or reassigning. The agent stays read-only.
- Approval comments. They are free text and may hold personal data, so they are never read.
- Charts across many records (for example "all pending approvals"). Existing record tables cover those.
- Showing the entry-condition text of a step. Only a "may be skipped" mark is shown.

## Anti-goals

- A journey that shows a step as done or pending when Salesforce says otherwise.
- Leaking personal data: approver details beyond name and title, comments, or condition values.

## Facts checked on the sandbox (counts only, user's account)

- Quotes have 81 approval runs (ProcessInstance): 53 approved, 20 rejected, 6 pending, 2 removed. 9 quotes have more than one run.
- Each run has up to 4 reached steps (ProcessInstanceNode, NodeStatus Approved/Rejected/Pending/Removed). The actions are in ProcessInstanceStep (StepStatus Started/Approved/Rejected/Removed/NoResponse/Reassigned). Who is currently pending is in ProcessInstanceWorkitem; all 9 pending actors on Quote are Users.
- Quote approval processes define 1 to 9 steps each (ProcessNode), but ProcessNode has **no order field**. Ordering by ProcessNode Id matched the real order in only 29 of 36 runs, so it cannot be used.
- The Metadata API `readMetadata('ApprovalProcess')` works for this account: HTTP 200, about 550 ms for 3 processes. It returns `approvalStep` in order, with entryCriteria. This is a SOAP POST, but it only reads.
- Approval objects are not on the personal-data block list. ProcessInstanceStep.Comments is a plain string field and must be excluded by name.
- The Tooling API has no ApprovalProcess type (INVALID_TYPE), and `/process/approvals/` fails (UNKNOWN_EXCEPTION). Neither can be used.

## Approaches considered

- **A. A new `approval_journey` lookup in the agent, drawn by the chat (chosen by the user).** Server-built from Salesforce data, like the relationship diagram. About 4 SOQL reads plus 1 metadata read, counted as one tool call.
- B. Let the AI assemble it from generic queries. Rejected: slower, and the AI could mix up or invent steps, and it cannot get the planned order.
- C. A separate lookup in the chat outside the agent. Rejected: it would duplicate the agent's access and personal-data rules.

## Design

### Agent: `agent/approvalJourney.ts` (new)

`createApprovalJourney(deps)` returns `journey(object, recordId)`. It is offered to every user as tool `approval_journey { object, record_id }`.

- **Input checks:**
  - `object` passes `checkObject` and must not be blocked.
  - `record_id` must match the SF_ID pattern.
  - Before anything else, the agent reads the record itself (`SELECT Id FROM <object> WHERE Id = '<id>'`). If the user cannot read the record, the answer is NO_DATA.
- **Reads, in order:**
  1. ProcessInstance for the record: Id, Status, CreatedDate, CompletedDate, ProcessDefinition.Name and ProcessDefinition.DeveloperName, SubmittedBy.Name. Newest first, at most 5 runs.
  2. ProcessInstanceNode for those runs: ProcessNodeId, ProcessNode.DeveloperName, ProcessNodeName, NodeStatus, CreatedDate, CompletedDate, LastActor.Name.
  3. ProcessInstanceWorkitem for pending runs: Actor.Name, Actor.Type, CreatedDate.
  4. `readMetadata('ApprovalProcess', '<Object>.<DeveloperName>')` for the latest run's process, to get the ordered steps and whether each has entry criteria.
- **Caching:** the metadata result is cached per process for 10 minutes in the agent process. It is setup data, not record data.
- **People:** only User Name (and Title, if added through the USER_FIELDS whitelist) and Group/Queue Name. Comments, emails and other User fields are never selected.
- **Building the journey:** for the latest run, walk the planned steps in metadata order and match each to its reached node by ProcessNode.DeveloperName = approvalStep name.
  - Reached: Approved → done, Rejected → rejected, Pending → in progress (actor from the workitem, days waiting from the workitem's CreatedDate), Removed → removed.
  - Not reached: if the run is still pending, the step is "not reached". If the run has ended, steps after the end are "not reached".
  - A step with entryCriteria is marked conditional.
  - Reached nodes with no matching planned step (the process changed later) are appended in time order.
- **When metadata cannot be read** (refused or failed): show the reached steps only, in time order, with the note "Planned steps not readable with your access." The answer still works.
- **Output:**
  - One table, `kind: 'journey'`, with columns Attempt, Step, Status, Approver, Date, Days waiting. Rows are the latest attempt's steps, then one summary row per earlier attempt.
  - A structured `journey` object returned with the answer, the same way the diagram is:
    `{ process, status, steps: [{ name, status: 'done'|'rejected'|'pending'|'removed'|'not_reached', actor?, date?, waitingDays?, conditional }], earlier: [{ attempt, status, endedAt?, endedStep? }] }`
  - Caps: at most 15 steps and 4 earlier attempts.
- **Budget:** counts as 1 call, using the same count-once wrapper as the setup tools. MAX_TURNS and MAX_SF_CALLS are unchanged.
- **Errors:** SESSION_EXPIRED is rethrown. NO_ACCESS or a refusal on the approval objects gives NO_ACCESS. A record with no approval runs gives NO_DATA with the message "This record has not been submitted for approval."
- **Prompt:** one line in the agent's tools guide: "For the approval status or progress of one record, find the record, then call approval_journey."

### Chat: hook-ups only

- `agentClient.ts`: an optional `journey` field in the result schema, plus `kind: 'journey'` on tables.
- `orchestrator.ts`: attach the journey by the same rule as the diagram (`withNotes`). It is never sent to the outer AI.
- `compose.ts`: `Answer.journey?`. Journey tables give no follow-up ids.
- `history/store.ts`: unchanged. A test confirms the journey stays out of follow-up context.
- `AnswerCard.tsx`: a single line, `{answer.journey && <JourneyView journey={answer.journey} />}`, above the record tables.

### Chat: drawing, new folder `src/components/chat/journey/`

- `journeyModel.ts`: pure functions that turn the journey into display items (status icon, label key, colour token, waiting text). Unit-tested.
- `JourneyView.tsx`: renders an ordered list (`<ol>`) of steps joined by connectors.
  - Left to right on wide screens; top to bottom on phones (CSS container query).
  - Done uses `--ok-text`, rejected `--fail-text`, in progress an accent colour, not reached a muted colour, with the same tokens in dark mode.
  - Icons come with text, so meaning is never carried by colour alone.
  - Earlier attempts appear as a small line above.
- `journey.css`: styles for this view only, in the existing glass style.
- i18n: status labels and "may be skipped", "waiting N days", "Attempt N" in `messages/en.json` and `messages/id.json`.

### Files

New:
- `agent/approvalJourney.ts`, `agent/approvalJourney.test.ts`
- `src/components/chat/journey/JourneyView.tsx`, `journeyModel.ts`, `journey.css`, plus their tests

Changed (small):
- agent: `agent/agent.ts` (tool def and exec case), `agent/sfTools.ts` (expose `journey`), `agent/prompt.ts` (one line)
- chat: `src/server/agentClient.ts`, `src/server/orchestrator.ts`, `src/server/answer/compose.ts`, `src/components/chat/AnswerCard.tsx`, `messages/*.json`

## Testing

- **Agent unit tests** (mocked Salesforce):
  - pending run with 2 done, 1 in progress and 2 not reached (one conditional);
  - rejected run followed by a pending resubmission;
  - metadata refused, falling back to reached steps only;
  - a reached step missing from the metadata;
  - a record the user cannot read gives NO_DATA;
  - a blocked object or bad id is refused with no request;
  - Comments is never selected;
  - counts as exactly one call.
- **Chat tests:** schema accepts and caps the journey; it is attached on both answer paths and never reaches the AI or the follow-up context; JourneyView renders statuses with text; the phone layout class is applied.
- **Live check after deploy (counts only):** a pending quote, a rejected-then-resubmitted quote, and a quote never submitted.

## Settled after review (calls marked "my call" can be changed by the user)

- **Metadata reader** (my call): a new small file, `agent/metadataRead.ts`. It sends one `readMetadata` SOAP request as the signed-in user (session header from the user's own token) and parses only `approvalStep` name, label, order and whether entryCriteria is present, from a fixed set of tags. Faults are mapped: INSUFFICIENT_ACCESS or similar → refused, which triggers the fallback; INVALID_SESSION → SESSION_EXPIRED. Nothing else in the XML is kept.
- **Acts as the user, always.** No service credential: the agent rule is unchanged.
- **Shared planned step order (the user's decision, option A).**
  - When a user's metadata read succeeds, the agent saves the process's planned steps to `/opt/sf-chatbot/data/agent/approval-steps.json`, keyed by `<Object>.<DeveloperName>` with the save time.
  - Only step name, label, order and conditional flag are saved, never record data. The data is sealed like the other stores, if the agent has a sealing helper; otherwise it is written with mode 600.
  - Users whose own read is refused get the saved order if it is under 7 days old. Otherwise they get the reached-steps fallback with the note.
  - Saved entries older than 7 days are refreshed by the next successful read.
  - Users who cannot read the record itself still get NO_DATA, because the record check comes first.
  - Accepted cost: users without setup access can see approval step names.
- **Which definition:** the run's own ProcessDefinition (DeveloperName from that run), not the currently active one.
- **Matching:** checked on the sandbox. ProcessNode.Name equals approvalStep label in 32 of 37 cases, and DeveloperName equals name in only 4. So match by label first, then by name, taking planned steps in order. Unmatched reached nodes are appended in time order.
- **Ended runs** (my call):
  - Approved: steps never reached are drawn as "skipped" (muted, dashed).
  - Rejected: the rejected step gets ✗ and later steps are "not reached".
  - Removed: shown as "Recalled at <step>".
  - Pending: conditional steps carry "may be skipped".
- **Several approvers on one step** (my call): all actors are listed, for example "2 approvers: A, B". The step is pending until Salesforce marks the node done.
- **Waiting time:** whole days, or "today" when under one day. Only pending steps show waiting time. Dates travel as ISO strings and are formatted in the browser in the user's locale.
- **Contract:** the `kind` enum gains `'journey'`. Agent and chat are always deployed together, and the chat ignores a missing `journey`.
- **Finding the record:** existing search and query tools find it, each counting as 1 call. The journey counts as 1, so a typical question uses 2 to 3 of the 6 calls.
- **Objects:** any approvable object the user can read, and only after the record access check. Tests use Quote and one other object.
- **Text limits:** step names and actor names are scrubbed and cut to 120 characters.

## Left to the builder

- Exact visual spacing and connector style, within the glass look.
- Whether Title shows under the approver name, if USER_FIELDS allows it.
- Internal function names.
