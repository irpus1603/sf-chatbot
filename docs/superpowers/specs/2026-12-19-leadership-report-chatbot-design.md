# Leadership Report Chatbot (v1): Design

Date: 2026-12-19
Status: Approved by the user (2026-12-19)
Parent architecture: `plan.md` (this doc narrows it to v1 and settles some of its open questions)

## 1. Intent and why

Business users (Leadership, Sales Heads, Sales team, Product team) want to ask questions
about CPQ sales performance in plain language and get answers and charts from live
Salesforce data.

v1 serves **Leadership** first. For leadership, trust in the numbers matters most. If the
chatbot gives a figure that differs from the Salesforce Reports and Dashboards leadership
already uses, the tool has failed. So v1 answers **only from existing, curated Salesforce
Reports** and does not build its own totals.

## 2. Goals, non-goals, anti-goals

**Goals (v1)**
- Leadership asks a natural-language question, such as "revenue per service this quarter" or
  "order status count last quarter". The chatbot picks the right curated Report, runs it with
  the right period and filters, and answers in text plus a chart.
- Every answer names the Report it came from (with a link to it in Salesforce), the period,
  and the filters applied, so a user can check it against Salesforce.
- Adding a new Report needs no code change or deploy: save it into a designated Salesforce
  folder with a good Description (section 5).
- The chatbot only sees the data the signed-in user could see in Salesforce.

**Non-goals (v1)**
- Ad-hoc aggregations straight from objects (SOQL). Planned for a later version, and those
  answers must be labelled "ad-hoc".
- Sales Head, Sales team and Product team audiences. They come later, each through its own folder.
- The embedded-in-Salesforce UI (iframe or Lightning Out). It comes after the standalone app;
  the design must not block it.
- Any write or modify operation on Salesforce data.
- Joined (multi-block) and large tabular Reports. Added only after we test how the API handles them (section 10).

**Anti-goals (count as failure even if it technically works)**
- An answer whose number does not match the same Report run in Salesforce with the same filters.
- Making up a number, or answering from a Report outside the curated folder.
- Showing a user data that their Salesforce permissions would hide.
- A chart that misrepresents the data, for example wrong axis or units, or mixing MRC and OTC.

## 3. Users and starting content

- **Users:** Leadership. Their Salesforce users need read access to the curated folder and
  to the underlying records.
- **Starting set of Reports**, the most recently used sales Reports in the cpqpro sandbox
  (all summary format, all have Descriptions):

| Report | Report type | Groupings | Measures | Default date filter |
|---|---|---|---|---|
| Revenue per Service | CPQ Quotes with Orders and Products | Close date → Service (L2) → Detail Service (L3) | Revenue (custom formula `CDF1`) | Opportunity Close Date, this fiscal quarter |
| Revenue per Detail Service | CPQ Quotes with Orders and Products | Product (L3) | MRC, OTC, Revenue | same |
| Potential Revenue per Order Date | CPQ Quotes with Orders and Products | Order date → Order status | MRC, OTC, Revenue | same |
| Status Order Count | CPQ Quotes with Orders and Products | Order status | Number of unique Quotes | same |
| Revenue by Product | Opportunity Product | Product group → Product | Total price (MRC) | Close Date, custom |

Deferred until tested: *Forecast Tracking with Sub Orders* (joined report) and *Sales Order
Tracking Data* (18-column tabular report).

**v1 is a pilot in the sandbox (user decided).** It runs against `b2b-io--cpqpro` only:
the Connected App, the "AI Chatbot – Leadership" folder and the pilot users all live in that
sandbox. Going to production is a later step (section 10), not part of v1.

## 4. Approaches considered

**How Reports are found and added (decided: A)**

- **A. A Salesforce folder is the list (chosen).** One folder, "AI Chatbot – Leadership", holds
  the Reports the chatbot may use. To add a Report, save it into the folder and write a
  Description. Folder sharing controls who can use which Reports, and later audiences get
  their own folders.
  Trade-off: answer quality depends on the Descriptions people write.
- B. A config list (Report ID, synonyms, allowed filters) kept in code or Custom Metadata.
  Gives the most control over matching, but every new Report needs a developer or admin
  change. Rejected because the user wants adding Reports to be simple.
- C. Search all Reports in the org (2,041 in the sandbox, mostly stale or duplicates).
  Needs no setup, but the chatbot could pick a stale sample Report, which breaks trust.
  Rejected.

**Where numbers come from (decided: Reports first)**
- Reports through the Analytics REST API (chosen for v1): the numbers match the dashboards and
  reuse the existing business definitions.
- Ad-hoc queries on raw objects: deferred, because their definitions can quietly drift from the dashboards.

**How the backend talks to Salesforce (user decided: Salesforce CLI)**
- **Salesforce CLI (`sf`) on the backend (chosen).** It has already been proven in this org,
  since the Report inventory was read with it, and it needs no Hosted MCP setup by an admin.
  Calls are wrapped behind the three tools in §5, so the transport can change later.
- Hosted MCP Server with custom Apex tools (`plan.md` §4): replaced for v1. It needs admin
  setup and an Apex deploy, and the claude.ai Salesforce connector is disabled in the user's
  Claude settings. It can come back later behind the same tool interface.
- Users typing their Salesforce username and password into the chatbot: rejected. The CLI has
  no password login (only web, JWT, sfdx-url and access token), Salesforce turns the OAuth
  username-password flow off by default and it skips MFA, and the backend would end up
  holding leadership's passwords.

**Sign-in (user decided)**: each user signs in on **Salesforce's own login form**
(OAuth web server flow with PKCE, username, password and MFA on Salesforce's page). The
backend receives that user's access and refresh token, and every CLI call runs **as that
user**, so Salesforce still enforces their permissions and sharing.

**Delivery order (decided, a proposal the user accepted)**: standalone web app first,
embedded in Salesforce later. Both use the same backend and sign-in.

## 5. How Reports are found and added (folder-as-registry)

### Convention for whoever adds a Report
1. Build or choose a Report (summary or matrix format preferred).
2. Save it into the folder **AI Chatbot – Leadership** (the name can change; the backend reads
   the folder name from configuration).
3. Write a **Description**: what the Report measures, the meaning of key fields (for example
   "Service = L1/L2 family, Detail Service = L3 offer, Revenue = MRC×… "), the default period,
   and any important filters it bakes in.
4. Done. The chatbot picks it up within the cache time-to-live (about 5 minutes).

### Salesforce tools (read-only, implemented with the Salesforce CLI)
Backend functions that the LLM calls as tools. Each one runs `sf` commands, for example
`sf data query` for the folder listing and `sf api request rest` for
`/analytics/reports/{id}/describe` and running the Report, **with the signed-in user's own
access token**. So Salesforce enforces folder sharing, object and field permissions, and
sharing rules. The LLM never sees the commands or tokens. It only sees the tool's input and
output. The tool contract below does not depend on the CLI, so the transport can later
change to a direct REST client or a Hosted MCP Server without touching the LLM layer or UI.

1. `list_reports()`. Returns the Reports in the configured chatbot folder(s) that the user can
   see: `id`, `name`, `description`, `format`, `reportType`, groupings (field and label),
   aggregates (field, label and data type, including currency), the standard date filter
   field and default, and the filterable fields with their allowed values where they are
   picklists.
2. `describe_report(report_id)`. Full metadata for one Report, used when the orchestrator
   needs details beyond what the list provides.
3. `run_report(report_id, date_range?, filters?)`. Runs the Report through the Analytics REST
   API with optional overrides:
   - `date_range`: either a relative literal (`THIS_FISCAL_QUARTER`, `LAST_FISCAL_QUARTER`,
     `THIS_FISCAL_YEAR`, …) or start and end dates. It applies to the Report's own standard
     date filter column only.
   - `filters`: extra filters only on fields the Report itself exposes (validated against
     `describe_report`). Filters already in the Report are **never removed**, only added to,
     so its business definition stays intact.
   - Returns **grouped totals only** (groupings plus aggregates, in a clean JSON shape), plus
     the effective filters and a link to the Report in Salesforce. Row-level detail is not
     returned in v1.
   - Rejects a Report ID that is not in the chatbot folder(s).

### CLI-specific requirements
- **Per-user isolation:** the CLI normally stores sign-ins in one shared local store. Two
  users' tokens must never mix. Run each call with that user's token in an isolated
  configuration (for example a per-user or per-request config directory, or the access-token
  login inside a sandboxed process), and clean it up afterwards. The builder must verify the
  exact mechanism and test it with two users at the same time.
- **Fixed commands only:** the backend builds commands from fixed templates plus checked
  parameters (Report ID from the folder list, allowed date literals, allowed filter fields).
  It never passes raw LLM text into a shell, and it calls `sf` without a shell to prevent
  command injection.
- **Speed:** each `sf` call starts a Node process (about 1–3 seconds). Cache `list_reports` and
  `describe_report` per user for about 5 minutes, and allow for this in the progress steps
  (§7). If it is too slow, swap in a direct REST client behind the same tools.
- **Token expiry:** refresh with the stored refresh token. If refresh fails, send the user to
  sign in again.

### What the chatbot may do with Report numbers (builder-check answer; my call, user to confirm)
- **Groupings are fixed.** `run_report` never changes a Report's groupings. A question that
  needs a grouping the Report doesn't have gets the "no matching Report" answer (with the
  closest Report named), not a recalculation.
- **The LLM never does arithmetic.** Every figure shown comes straight from the Analytics API
  response: group values, subtotals and grand totals.
- **Display-only changes are done in backend code, deterministically:** sorting, top-N, and
  percent of the Report's own grand total. Shares are never computed for unique-count
  aggregates (for example "unique Quote Number"), because those can't be added up.
- **Follow-up chips** offer only what the Report supports: another period, another allowed
  filter value, or drilling into a grouping level the Report already has. So "Split by
  product" appears only on a Report grouped by product.

## 6. Flow per question

1. The user asks a question in the chat UI.
2. The orchestrator (an LLM with tool use) calls `list_reports` (cached per user for about 5 minutes) and
   picks the best Report from names and Descriptions. If nothing fits, it says so and names the
   closest Report(s). It never makes up a number.
3. It works out the period and filters from the question and calls `run_report`.
4. It writes the answer: a short text, the key figures, and a **chart spec**.
5. The **spec validator** (`plan.md` §6) checks the chart spec: allowed chart types (bar, line,
   pie, table), field names that exist in this Report's result, numbers that match the
   returned data, and units and currency labelled. If it fails, the answer is text only.
6. The chart engine draws the validated spec.
7. Every answer shows a footer with the Report name and link, the period, the filters, and
   when the data was fetched.

The orchestrator holds no data between turns. Every figure is fetched again each time (`plan.md` §5).

## 7. Front-end design (standalone web app, v1)

Status: layout A chosen by the user (2026-12-19) in cpass-portal's tenant glass style.

### Principles
- **Answer first, proof always visible.** The headline figure and chart lead, and the source
  footer (Report, period, filters, fetched at) is never hidden. This is what makes leadership trust it.
- **Laptop and phone.** Leadership often checks on mobile, so the layout is responsive from about 360px wide.
- **Built so it can be embedded later.** The same app has a compact mode (about 400px wide,
  no sidebar) for a Salesforce Utility Bar or iframe, so embedding later is a layout switch, not a rewrite.

### Layout (desktop)
```
┌──────────────┬──────────────────────────────────────────────────┐
│ ☰ CPQ Insight│  Revenue per service this quarter?          [you] │
│              │                                                   │
│ + New chat   │  ┌─ Answer ────────────────────────────────────┐  │
│              │  │ Revenue this fiscal quarter: Rp 12.4 B       │  │
│ Recent       │  │ Top: Connectivity (48%), Cloud (21%) …       │  │
│  • Rev / svc │  │ ┌────────────── bar chart ───────────────┐   │  │
│  • Orders Q3 │  │ │ ███████ Connectivity                   │   │  │
│              │  │ │ ████ Cloud                             │   │  │
│ Reports (5)  │  │ └────────────────────────────────────────┘   │  │
│  Revenue per │  │ [Chart | Table]   [⤓ PNG] [⤓ CSV]            │  │
│  Service  ⓘ  │  │ ───────────────────────────────────────────  │  │
│  Status Order│  │ Source: Revenue per Service ↗ · FQ4 FY26 ·   │  │
│  Count    ⓘ  │  │ Closed Won, offer O_ · fetched 14:02         │  │
│  …           │  └──────────────────────────────────────────────┘  │
│              │  Try: [Same, last quarter] [Split by product]      │
│ [user ▾]     │  ┌──────────────────────────────────────────────┐  │
│              │  │ Ask about revenue, orders, products…     ➤   │  │
└──────────────┴──┴──────────────────────────────────────────────┴──┘
```
(The figures in this sketch are made up, only to show the layout.)

### Parts
- **Sidebar:** new chat, recent conversations (questions only, stored per user), and the
  **Reports list** (live from `list_reports`). Each Report has an ⓘ that shows its Description,
  so users can see what the chatbot can answer, and clicking a Report puts a starter question
  in the input box. On mobile the sidebar becomes a drawer.
- **Empty state:** short intro plus suggested questions built from the Reports in the folder,
  for example "Revenue per service this quarter".
- **Answer card:** headline figure and one-line summary, then the chart (or table), a
  Chart/Table toggle, download of the totals as PNG and CSV (totals only, never rows), and the
  **source footer** with a link that opens the Report in Salesforce.
- **Follow-up chips:** 2–3 suggested follow-ups, such as changing the period or splitting by a grouping.
- **Progress while working:** visible steps, for example "Finding report… → Running *Revenue
  per Service* (this fiscal quarter)…", so the wait makes sense and the user can see which
  Report was chosen.

### States that must be designed
- **No matching Report:** "I can only answer from the Leadership reports. The closest is
  *X*." plus a link to the Reports list, never a made-up number.
- **Chart failed validation:** text and table only, with a small note.
- **No data for the period or filters:** say so, and suggest a wider period.
- **No access:** the user can't see the folder or Report. Show "Ask your Salesforce admin
  for access to *AI Chatbot – Leadership*."
- **Session expired or Salesforce unavailable:** sign in again, or retry.

### Visual (user decided: follow cpass-portal's tenant glass design)
- Reuse the **cpass-portal tenant "glass" design** (`~/Supriyadi/Projects/jasmin/cpass-portal/frontend`):
  `src/styles/tokens.css` (SOCA tokens, IOH brand yellow `--brand` as a fill only, never as
  text on white) and `src/styles/glass.css` (`.app-glass.shell`: warm blob field, glass panels,
  252px glass sidebar, raised active nav chip, Inter). Copy the tokens, don't fork them, as
  cpass-portal itself does with SOCA.
- Light theme by default, with dark mode via `data-theme` as in cpass-portal.
- Charts use the token chart series (`--soca-chart-s1…s5`, fixed order), always with legend,
  tooltips and a table view. Units and currency (IDR, abbreviated K/M/B) appear on axes and
  tooltips, and MRC vs OTC is always labelled.
- Sign-in page: glass card, one yellow "Sign in with Salesforce" button.
- Approved mockup: layout **A, chat with sidebar**
  (`.superpowers/brainstorm/*/content/layout-v2-cpaas.html`). Option B, the KPI-tile "briefing"
  home, was not chosen; it may come back later.

### Language (my call, user to confirm)
English and Bahasa Indonesia, with a switch in the top bar as in cpass-portal. UI strings come
from `messages/en.json` and `messages/id.json`. The LLM answers in the user's chosen language.
Number and date formatting follow the locale.

### Tech (follows cpass-portal; user can override)
Next.js (App Router) with Tailwind 4, `next-intl` for EN/ID, and **ApexCharts**
(`react-apexcharts`) as the Chart component that renders the validated spec. This is the
same stack as cpass-portal, so its tokens and patterns carry over. Answers stream in. The
front end never holds Salesforce tokens.

## 7a. LLM layer (user decided: LLM API, provider can be switched)

- The user will use a hosted LLM API such as OpenAI, Claude (Anthropic) or DeepSeek.
- The orchestrator talks to the model through a **provider-neutral interface**: messages,
  tool definitions (`list_reports`, `describe_report`, `run_report`) and tool-call results.
  Each provider gets an adapter; which provider and model to use is configuration, not code.
- The provider must support reliable **tool or function calling**. Providers and models are
  compared on a small **test set** of leadership questions with known correct Report and filter
  choices before one is picked, and again whenever one is switched.
- What is sent to the model: the question, Report names, Descriptions and metadata, and
  **grouped totals** (group labels and numbers). No row-level records in v1.
- Data caution (for the user's security or compliance owner to confirm): group labels can
  contain customer company names if a Report is grouped by account. Check each provider's
  data-retention terms and where it processes data before use. DeepSeek's API in particular
  processes data outside Indonesia, so check it against company policy for sensitive revenue data.

## 8. Constraints

- Sign-in: Salesforce login form (OAuth 2.0 web server flow with PKCE) through one Connected
  App or External Client App. The refresh token is stored encrypted on the server. The
  browser only gets the backend's own session and never sees Salesforce tokens. The chatbot
  never asks for or stores Salesforce passwords.
- Read-only Salesforce access through the Salesforce CLI, run as the signed-in user. The
  LLM never writes SOQL, CLI commands or raw API calls; all access goes through the three tools.
- The Analytics REST API returns at most about 2,000 detail rows per synchronous run. Summary results
  are fine. This is one reason row-level output is out of scope for v1.
- CPQ pricing and pipeline data is sensitive: the standalone path gets a shorter session timeout.
- Logs must not store record-level customer data. Log questions, the Report chosen, the
  filters, timings and errors, but not result rows.
- Business vocabulary must be read from Report Descriptions, not hard-coded: MRC
  (recurring), OTC (one-time), Service L1/L2, Detail Service L3, TCV/ACV, fiscal quarter.

## 9. Decided so far

- Leadership first. Other audiences come later, each through their own folder.
- Answers only from curated Reports (option A); ad-hoc comes later.
- Folder-as-registry for finding and adding Reports.
- Start with the 5 summary Reports above; joined and tabular Reports wait until tested.
- Standalone web app first; embedded later.
- **v1 is a sandbox pilot** on `b2b-io--cpqpro`; production comes later.
- Front end: layout A (chat with sidebar) in cpass-portal's tenant glass style, on cpass-portal's stack.
- Salesforce access through the **Salesforce CLI**, run as each signed-in user (replaces Hosted MCP for v1).
- Users sign in on **Salesforce's own login form**. The chatbot never handles passwords.
- LLM through a hosted API (OpenAI, Claude or DeepSeek), switchable by configuration.
- Chart rendering by a Chart component fed a validated spec (`plan.md` §6–7).

## 10. Left to the builder / still open

- Exact per-user isolation mechanism for CLI sign-ins (§5), tested with two users at the same time.
- Admin setup: create the Connected App or External Client App (callback URL, scopes `api`,
  `refresh_token`) and the "AI Chatbot – Leadership" folder, and confirm leadership profiles
  have "API Enabled". Owner: the user's Salesforce admin (name to be confirmed).
- How the Analytics API handles joined Reports, before adding *Forecast Tracking with Sub Orders*.
- Backend language and framework, hosting location, chat UI framework, chart library.
- Which LLM provider and model to start with (picked by the test set in §7a, within company data policy).
- The validator's exact JSON schema.
- Later, not v1: moving to production. Re-create the Connected App and folder there, check the
  production Reports match the sandbox ones, and have leadership sign off that the numbers
  match their production dashboards.
