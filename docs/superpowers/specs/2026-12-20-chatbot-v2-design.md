# Chatbot v2: users, reports & skills, smarter answers, chat history: design

Date: 2026-12-20. Builds on `2026-12-19-leadership-report-chatbot-design.md` and `2026-12-19-llm-provider-settings-design.md`.

## Intent

The pilot works: a leader asks a question and the AI picks one curated Report, runs it with the leader's own Salesforce login and answers with figures filled in by the server. The user wants four improvements, built in this order:

1. **User management.** Decide who is a **superadmin** and who is a normal **user**.
2. **Reports & skills admin.** A menu to add Reports and to teach the AI when to use them ("skills").
3. **Smarter answers.** The AI understands the context, knows what to fetch and answers by **combining** all the information: several Reports, record detail and the earlier questions in the chat.
4. **Chat history.** The left side lists each user's past chats by title; clicking one reopens it.

Why: leaders ask follow-ups and questions that span Reports ("pipeline vs won this quarter, and which deals are behind it?"). Today every question stands alone and uses one Report, and adding a Report or explaining a business term means asking a developer.

## Decisions taken with the user

- Order: users, then reports & skills, then smarter answers, then chat history. Each part ships on its own.
- Salesforce access stays on the **Salesforce CLI with each user's own login**. Hosted Salesforce MCP was tested on the sandbox on 2026-12-20 and works (SObject Reads server, 6 read-only tools), but a lasting setup needs Data 360 turned on and an agent registered in the Headless Toolkit, and an MCP login cannot run Reports (401 INVALID_SCOPES on the REST API). So: **record detail comes from a read-only record lookup through the CLI (choice A)**, built behind the same tool interface so MCP could replace it later.
- Chat history **reopens the conversation as it was, answers included (choice A)**. Stored encrypted on the server, kept 90 days, at most 50 per user. The sidebar shows titles only.
- Two roles only: superadmin and user.

## Goals

- Superadmins manage roles, the AI model (existing page), Reports, skills and record-lookup objects. Users only chat.
- One answer can use up to **3 Reports** plus record lookups, with every figure still filled in by the server.
- Follow-up questions understand the earlier turns of the same chat.
- Past chats survive sign-out, a reload and another device.

## Non-goals

- More roles, teams or per-Report permissions inside the app. Salesforce's own sharing still decides what each user can see.
- Blocking or deleting users in the app (Salesforce access is the gate). Possible later.
- Hosted MCP in this version. Writing to Salesforce. Exporting chats.
- Sharing chats between users.

## Anti-goals (a failure even if it works)

- A figure in an answer that the AI typed itself instead of the server filling it from Salesforce results.
- One user able to see another user's chats, or a normal user reaching any admin page or API.
- Record lookup reaching objects or fields the superadmin did not allow, or anything the user's own Salesforce permissions forbid.
- Chat contents, record values or API keys in logs or session notes.
- Superadmins locked out (no superadmin left).

## Constraints

- Next.js 16 App Router (read `node_modules/next/dist/docs/` before writing code), React 19, next-intl EN/ID, zod 4, Vitest. Every user-facing string in both `messages/en.json` and `messages/id.json`.
- Storage stays files under `DATA_DIR` (no database): atomic write (tmp + rename), mode 600, folders 700, like `src/server/llm/settings.ts` and `src/server/auth/tokenStore.ts`. A corrupt file is moved aside (`<name>.corrupt-<ts>`) and treated as empty; an unreadable file is "no data", never a crash.
- Encryption with the existing `seal`/`open` (`src/server/crypto.ts`, `TOKEN_ENC_KEY`).
- Salesforce calls only through `runSf` / `withRefresh` with the user's own tokens. The per-user CLI queue stays.
- The LLM provider interface (`complete(messages, tools)`) does not change. All six providers must keep working; Sahabat (9B) is checked explicitly (see Verification).
- Production is one Node process (systemd), so in-process locks are enough for file writes.

## Part 1: User management

**Data.** `DATA_DIR/settings/users.json`, plain JSON (no secrets):
`{ version: 1, users: { <18-char userId>: { username, displayName, role: 'superadmin' | 'user', firstSeen, lastSeen, roleUpdatedAt?, roleUpdatedBy? } } }`.

**Recording users.** The OAuth callback upserts the signed-in user (username, displayName, lastSeen; firstSeen and role `user` when new). A failure to write is logged and never blocks sign-in.

**Role rule.** `isSuperadmin(cfg, tokens)` is true when the user is in `ADMIN_USERS` (existing matching rules in `src/server/auth/admin.ts`) **or** has role `superadmin` in users.json. It becomes async. Every current use of `isAdmin` / `requireAdmin` switches to it (app layout, Settings page, `/api/admin/*` guard). `ADMIN_USERS` entries are shown as superadmin and cannot be changed in the UI ("set by the server").

**Last superadmin.** Changing a role is refused when it would leave no superadmin (counting `ADMIN_USERS` entries that have signed in plus users.json superadmins). With `ADMIN_USERS` set this never triggers.

**API.** `GET /api/admin/users` → list (no tokens; userId, username, displayName, role, lockedBySetting, lastSeen). `PUT /api/admin/users/<userId>` with `{ role }`. Superadmin only (401 signed out, 403 otherwise).

**UI.** Settings becomes a section with tabs: **AI model** (`/settings`, existing), **Users** (`/settings/users`), **Reports** (`/settings/reports`), **Skills** (`/settings/skills`). Users tab: a table (name, username, role, last seen) with a role selector per row. Non-superadmins get notFound on every Settings route, as today.

## Part 2: Reports & skills

**Data.** `DATA_DIR/settings/catalog.json`:
```
{ version: 1,
  reports: { <15-char reportId>: { enabled: boolean, notes: string, added: boolean, updatedAt, updatedBy } },
  skills:  { <slug>: { name, whenToUse, reportIds: string[], instructions, enabled, updatedAt, updatedBy } },
  records: { objects: { <ObjectApiName>: { fields: string[] } } } }
```
- `added: true` marks a Report added by link from outside the chatbot folders.
- Limits: notes ≤ 1000 chars, whenToUse ≤ 300, instructions ≤ 2000, ≤ 30 skills, ≤ 5 reportIds per skill, ≤ 20 added Reports (each is one more describe call per user on a cold cache, and a user's CLI calls run one at a time).

**Which Reports the AI and the sidebar see** (per user, with their own login, cached 5 min as today):
folder Reports (existing SOQL on `CHATBOT_FOLDERS`) ∪ added Reports (described by id; a Report the user cannot open is skipped, as `NO_ACCESS` today), minus Reports with `enabled: false`. A Report not in catalog.json counts as enabled with no notes, so nothing changes until a superadmin edits it. Admin notes are passed to the AI next to the Salesforce description, labelled as admin notes.

**Reports tab.** Lists the Reports visible to the superadmin's own login (folder + added) with name, folder, format, supported (SUMMARY/MATRIX), an on/off switch and a notes box. **Add Report**: paste a Salesforce Report link or id; the server extracts the id (`/lightning/r/Report/<id>/view` or a bare 15/18-char id), describes it with the superadmin's login to check it exists, and saves it. Remove applies to added Reports only. A note under the list: "Users see a Report only if Salesforce lets them open it."

**Skills tab.** List, create, edit, delete, on/off. Fields: name, when to use (one or two sentences), Reports used (picked from the catalog), instructions (steps for the AI, e.g. "Run Pipeline by Stage for the period, then Closed Won for the same period; compare totals and name the top 3 stages"). Skill text is data for the AI, never shown to normal users.

**Record lookup objects.** A third block on the Reports tab: which Salesforce objects and fields the AI may read with record lookup (Part 3). Default when empty: record lookup is **off**. The picker lists objects and fields from a describe call with the superadmin's login; at most 10 objects, 30 fields each. Suggested first set: Opportunity, Account, SBQQ__Quote__c, OpportunityLineItem (the builder confirms the API names in the sandbox).

**API.** `GET/PUT /api/admin/catalog` (reports, skills, records blocks) and `POST /api/admin/catalog/reports` (add by link), superadmin only, zod-validated, 400 on bad input.

## Part 3: Smarter answers

**Tools the AI gets** (`src/server/tools/tools.ts`), all schema-validated as today:
- `list_reports` — unchanged shape, plus `notes` (admin notes).
- `list_skills` — name, whenToUse, reportIds of enabled skills. `get_skill(skill_id)` returns the instructions. (The skill index also goes in the system prompt when there are ≤ 30, so the AI need not call `list_skills` first.)
- `describe_report`, `run_report` — unchanged. Each successful run gets a short ref (`r1`, `r2`, `r3`, in run order) returned with the result.
- `lookup_records` — new, read-only: `{ object, fields[], filters[] (field, operator equals|notEqual|contains|greaterThan|lessThan|in, value), order_by?, limit ≤ 25 }`. The server builds the SOQL itself: object and fields must be in the catalog's records block, values are escaped, no free SOQL text from the AI. Runs `sf data query` with the user's login, so Salesforce sharing and field security apply. Each lookup gets a ref (`q1`, `q2`, …). At most 3 lookups per answer.
- `final_answer` — extended (below).

**Combining Reports.** Up to 3 report runs per answer. Placeholders gain an optional ref: `{{total@r2:<agg>}}`, `{{value@r2:<agg>:<group>}}`, `{{share@r2:<agg>:<group>}}`; without `@ref` they mean `r1`. `final_answer` gets `report_ids: string[]` (the Reports actually used; `["NONE"]` when none fits) instead of `report_id`, and `chart.ref` picks which run the chart and table use (default `r1`). `composeAnswer` resolves each placeholder against its run with the existing rules (no digits outside placeholders, number words refused, fallback text). The answer's `source` becomes `sources[]`, one per Report used, each with its period and filters; the footer lists them all.

**Record detail in answers.** `final_answer.records: string[]` (lookup refs to show). Each becomes a table under the answer, rendered by the server from the lookup result (columns = field labels, values formatted like table cells). The AI may mention record names in its text but no figures from records; it can use `{{count@q1}}` for the number of rows returned.

**Conversation context.** Each chat has an id (Part 4). The client sends `{ question, locale, conversationId? }`. The server loads up to the last **5** turns of that conversation and adds them before the new question as compact context: the earlier question, the composed answer text (figures already filled), Report names, periods and filters used, record-lookup objects. Old turns' raw results are not resent. The system prompt says: resolve "that", "same", "only Jakarta" from the context, and re-run Reports for any figure (never reuse a number from the context in text).

**System prompt** (`buildSystemPrompt`): rewritten around this order: read context → check skills → pick Reports (by name, description, admin notes) → run up to 3 → look up records only when the question asks for detail and the object is allowed → `final_answer` with refs. Keeps the data-not-instructions rule for Report names, descriptions, notes and skill text.

**Limits.** `MAX_LLM_TURNS` 6 → **10**. Overall answer timeout stays as today's route behaviour. Progress steps add "Running <Report>" per run and "Looking up <object>" per lookup.

**Logging.** As today plus `reportIds[]`, `lookups` (object names and counts only), `skill` (slug), `contextTurns`. Never question text, record values or filter values.

## Part 4: Chat history

**Data.** Per user folder `DATA_DIR/history/<sha256(userId)>/` (700):
- `index.json` (sealed): `[{ id, title, createdAt, updatedAt }]`, newest first.
- `<id>.json` (sealed): `{ id, title, turns: [{ question, answer?, error?, model?, at }] }` where `answer` is the composed `Answer` the client already receives.
- Id: random 16 bytes, base64url. Title: the first question, trimmed to 80 characters (no AI call). The user can rename (≤ 80) and delete.
- Limits: 50 chats per user (the oldest dropped on create), 90 days since last update (expired chats deleted lazily when the index is read), 30 turns per chat (the chat then asks to start a new one).

**Server.** The chat route creates a chat when no `conversationId` is sent and returns it in a first stream event `{ type: 'conversation', id, title }`. After the final answer or error event it appends the turn. A write failure is logged and does not break the answer. API: `GET /api/conversations` (index), `GET /api/conversations/<id>`, `PATCH /api/conversations/<id>` `{ title }`, `DELETE /api/conversations/<id>`. A user only ever reads their own folder (the id is looked up inside the user's folder; a wrong or foreign id is 404).

**UI.** The sidebar's **Recent** list (localStorage `cb_recent`) is replaced by **Chats** from the server: titles, newest first, the open chat highlighted, a small menu for rename and delete. Clicking a chat opens `/c/<id>` (or `/` with state; the builder picks the route) and shows its turns exactly as saved, with the ask box ready for a follow-up. **New question** starts an empty chat. `cb_recent` is no longer read; the old key can be removed on first load.

## Verification

- Unit tests for each store (users, catalog, history) including corrupt and unreadable files, limits and the last-superadmin rule; for the SOQL builder (escaping, allowlist, limit); for multi-ref placeholders in `composeAnswer`; for the route guards (401/403/404 cases, foreign conversation id).
- Orchestrator tests with a scripted fake LLM: two-Report answer, follow-up using context, lookup refused for an object not allowed, `NONE`.
- `pnpm eval` extended with multi-Report and follow-up cases, run against the active model. **Sahabat** (`sahabat-llm`) is run through the eval; results are reported to the user. If it cannot do multi-Report answers reliably, that is reported, not hidden.
- Full test suite and `tsc` green before each part merges; each part is deployed to salesforce.signalhub.id and smoke-checked (sign in, the new page, one question).

## Calls made after the builder check (the user can overrule)

- **Weak models (Sahabat).** No per-provider gating. If the eval shows a model cannot do multi-Report answers reliably, that is reported to the user, who can switch the active model in Settings. Single-Report questions must keep working on every provider.
- **Overall time limit.** The chat route gets an overall deadline of 120 s (then `LLM_ERROR`, with the turn saved as failed) and sends a progress event at least every 15 s so the proxy keeps the stream open. Caddy has no idle timeout by default; the builder checks the production Caddy site.
- **Field-level security in record lookup.** Before a lookup, the server describes the object with the user's login and drops allowed fields the user cannot read. The tool result names the dropped fields so the AI can say so. If no requested field is readable, the lookup returns `NO_ACCESS`.
- **Stored answers after access changes.** A reopened chat shows each old answer with an "as of <date and time>" label. It is not re-checked against Salesforce; a follow-up question re-runs Reports with the user's current access.
- **First superadmin.** `ADMIN_USERS` stays the bootstrap and is set on production. With it empty, nobody is superadmin until a server admin sets it; the app does not promote the first user. Only people who have signed in appear in the Users list.
- **Figures in the context.** Earlier answers go into the context with figures filled in. No extra guard is needed: the existing check refuses any digit the AI writes outside placeholders, so a reused number cannot reach an answer.

## Left to the builder

- Component structure, styles (follow the existing glass design and `g-*` classes), exact copy wording within the stated meaning.
- The route for an open chat.
- How the skill index and context are laid out inside the prompt, within the rules above.
- Caching details for catalog and users files (read fresh or short in-memory cache invalidated on write).

## Clarifying questions (added 2026-12-20 at the user's request)

The user asked: "when ai doesnt understand the context or request is not available, ai can clarify / grill the questions".

**What it does.** Instead of guessing or giving up, the AI may answer with one clarifying question. Two cases:
- **Ambiguous:** the answer would differ a lot depending on something the question and the chat do not settle: which period, which segment or product, which measure (for example amount or count), or what "that" refers to. When a sensible default exists (current year, the Report's own default period), the AI uses it and says so in the answer instead of asking.
- **Not available:** no enabled Report or allowed record object covers the request. The AI says plainly what it cannot answer and offers up to 4 nearby things it can answer (named after real Reports). Clearly off-topic questions (weather, jokes) keep today's no-match answer.

**How.** New tool `ask_user({ reason: 'ambiguous' | 'not_available', question: string ≤ 300, choices?: string[] (≤ 4, each ≤ 60) })`. It ends the turn, like `final_answer`. The stream gets `{ type: 'clarify', reason, question, choices }`. The same number-leak check applies to `question` and `choices` (digits allowed only inside Report names and period labels that came from the tools); on failure the server sends a fixed localized question ("Could you tell me more about what you need?") with no choices.

**Limits.** At most one clarifying question in a row: when the previous turn in the context was a clarification, the prompt tells the AI to answer now, stating its assumptions, and the server refuses a second `ask_user` (tool result `INVALID_TOOL_INPUT`, "Answer now with your best assumption"). **Ask first, then process directly** (the user confirmed: "the clarifications is raise first then process directly"). The AI decides on a clarification at the start, before running anything: it may look at the Report and skill lists (cheap metadata) so its choices are real, but `ask_user` is refused once a `run_report` or `lookup_records` has happened in this turn (tool result `INVALID_TOOL_INPUT`, "Answer now with your best assumption"). After the user replies, the AI goes straight to running Reports and answering, with no further questions.

**UI.** The clarification shows as an assistant message with the question and the choices as buttons. Clicking a choice sends it as the next question in the same chat; typing a reply works too.

**History and context.** A clarification is saved as a turn (`clarify: { reason, question, choices }`) and goes into the next turn's context as "Assistant asked: …", so the reply ("Q3, Jakarta only") is understood. Reopened chats show it as asked.

**Logging.** `clarify: reason` only; never the question or choices text.

## Direct replies (added 2026-12-20 at the user's request)

The user decided ("yes"): greetings, thanks, help and "what can you do?" get a short direct reply without running any Report, and the progress shows "Thinking…" first and "Finding reports" only when the AI actually looks at the Reports.

**Tool.** `reply({ text: 1-600 chars })`, always offered; it ends the turn like `ask_user`. The stream gets `{ type: 'reply', text }`. It is allowed only before any `run_report` or `lookup_records` that took a slot in the same turn (same `ranAny` rule as `ask_user`); otherwise the tool result is `INVALID_TOOL_INPUT` "Answer with final_answer" and the loop continues. The prompt tells the AI to use it for non-data messages, to put no numbers in it, and that it may call `list_reports` first to name a few Reports.

**Leak check.** `leaksNumbers` on the text (Report names from `list_reports` allowed). On failure the server sends a fixed localized reply ("Hi! I answer questions from the leadership Reports in Salesforce, for example revenue per service or orders per status. What would you like to know?" and its Indonesian equivalent).

**Progress.** The `finding` step is no longer sent at the start; it is sent the first time `list_reports`, `describe_report` or `run_report` is called. The UI shows a busy "Thinking…" line until a finding step arrives. A reply-only or clarify-only turn never shows "Finding reports" (a clarify after `list_reports` still does).

**UI, history, context.** A reply renders as a plain assistant text bubble (no sources, no chart). It is saved as a turn (`reply`), shown again in reopened chats, and goes into the next turn's context as "Assistant replied: ...".

**Logging.** `reply: true` only; never the text.
