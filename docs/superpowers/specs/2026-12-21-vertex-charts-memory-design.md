# Vertex Gemini, charts for agent answers, record memory: design

Date: 2026-12-21. Status: approved approaches (user, 2026-12-21); design pending approval.

## Why

- The organisation wants to run Gemini through its own Google Cloud project (Vertex AI) with a service account, not an AI Studio API key.
- Agent answers (Salesforce records) show only tables. Users want a chart too, drawn with the existing chart component.
- Follow-up questions about records ("latest update on the second one") fail: the chatbot keeps only table titles from earlier turns and the agent keeps nothing.

## Goals

1. A new model option "Gemini (Vertex)" on the settings page, usable by the chatbot and the agent like every other provider.
2. Agent answers can carry one chart built only from the rows already loaded in an agent table.
3. Follow-ups can name records from earlier turns of the same chat.

## Non-goals

- No grouping, counting or summing of agent rows in charts (user decision: "only create chart based on loaded data"). Totals and counts still come only from Reports.
- No memory inside the agent. The agent stays stateless.
- No change to the existing AI Studio "Gemini" option.
- No per-model choice for the agent (offered earlier, not requested now).

## Anti-goals

- The service-account JSON must never appear in logs, API responses, the browser after saving, error text or the chat.
- A chart must never show a number that is not in the table next to it.
- Memory must not turn into a second copy of record data: only identifiers, capped.

## Constraints (existing rules that still bind)

- Logs never contain question text, SOQL, record values, tokens or keys.
- Keys are sealed with `open`/`seal` (`src/server/crypto.ts`) under `DATA_DIR/settings/llm.json`; only the last 4 characters are shown.
- The number-leak check (`src/server/answer/numberLeak.ts`) still applies to AI text.
- Next.js 16 conventions (AGENTS.md). Server is Ubuntu, IPv4 only (NODE_OPTIONS already set).

## Approaches considered

| Part | Chosen | Rejected and why |
|---|---|---|
| Vertex | Vertex AI OpenAI-compatible endpoint; access token from the service account (Google auth library), cached and refreshed before expiry; reuse `createOpenAiCompatProvider` | Native Google Gen AI SDK: a new adapter with its own tool-call mapping, more code to maintain |
| Charts | `final_answer` names one agent table, a label column and a number column; the server builds the chart from those rows (one bar per row, top N) and renders it with `ChartView` | Agent chooses charts itself: it does not know the screen and its output gets more complex |
| Memory | Chat context keeps up to 10 identifiers per loaded table plus the agent's short note; the chatbot writes them into its agent question | Agent keeps its own per-chat memory: more stored data, harder clean-up, two memories that can disagree |

## Design

### 1. Gemini (Vertex)

- New provider id `vertex`, label "Gemini (Vertex)", in `src/lib/providers.ts`.
- Settings stored per provider as today, plus for `vertex`: the service-account JSON (sealed, in place of the API key; shown as "service account …<last 4 of client_email's local part or key id>"), `region` (default `global`; any Vertex region id such as `asia-southeast2` may be typed), and the model (default `gemini-2.5-flash`). The project id is read from the JSON's `project_id`.
- Validation on save: JSON parses; `type` is `service_account`; `project_id`, `client_email`, `private_key` present; size ≤ 10 KB. Errors say which field is missing, never echo values.
- Storage: the JSON is sealed in the existing `keySealed` slot; `StoredProvider` and `LlmSelection` gain an optional `region`. As today, saving with the JSON box empty keeps the saved one. Complete selection for `vertex`: model, region and a saved service account.
- Provider: base URL `https://{host}/v1/projects/{project}/locations/{region}/endpoints/openapi`, where host is `aiplatform.googleapis.com` for `global` and `{region}-aiplatform.googleapis.com` otherwise; model sent as `google/{model}`. Bearer token from the service account (scope `https://www.googleapis.com/auth/cloud-platform`): a JWT signed RS256 with Node `crypto` and exchanged at `https://oauth2.googleapis.com/token` (no new dependency), cached in memory per service account and refreshed about 5 minutes before expiry. Token errors map to `LLM_ERROR` with no message (same `toLlmError` rules).
- Settings UI (`LlmSettings.tsx`): for Vertex, a file picker or paste box for the JSON, a region field and the model field. The admin route accepts the JSON in its own field with the 10 KB cap.
- The agent reads the same selection (it already uses `resolveEffectiveSelection`), so it works for both.
- Setup note for the admin: the service account needs the "Vertex AI User" role in its project.

### 2. Charts on agent answers

- `final_answer` gets an optional `record_chart`: `{ ref: "qN", label_column, value_column, type: "bar" | "pie", top_n? }`. Columns are named by their labels as shown in the table.
- The server checks: the ref exists; both columns exist in that table; every value in the value column of the charted rows is a number (or empty, which is skipped); at most 20 bars (top N by value, default 10). Otherwise no chart and the table shows as today (same quiet fallback as Report charts).
- The chart uses the existing `Answer.chart` shape (`categories`, one series, `unit` currency when the column type is currency, else number), so `ChartView` renders it unchanged. A caption under it says "From the N records shown", N = rows charted.
- One chart per answer: when an answer has both a Report chart and a record chart, the Report chart wins.
- The system prompt tells the model when a record chart fits (comparing records by one number) and that it must not ask for totals.

### 3. Record memory for follow-ups

- When a turn is stored, each record table also keeps up to 10 identifiers from its first 10 rows, taken from its identifying column: the first column whose field is `Name`, ends in `Number` (OrderNumber, QuoteNumber, CaseNumber, ContractNumber), or is `OrderReferenceNumber`; else the first column. Chosen on the chatbot side from the agent table's column fields; the agent is unchanged. New stored fields are optional, so old chats still load. They hold values the table already showed, so the history API may return them. The agent's short note is kept too (it already passed the leak check).
- `contextMessage` adds, per earlier turn: `Records: <table title>: <id1>, <id2>, …` and the note. These lines are marked as data, not instructions, like the rest of the context.
- The system prompt tells the chatbot to put the record's identifier into its `ask_salesforce` question when the user refers to an earlier record ("the second one", "that order").
- No change to the agent.
- The number-leak check is unchanged: it compares answer text with the current turn's tables only, so identifiers from earlier turns in the context or in an `ask_salesforce` question are not flagged.

## Left to the builder

- Exact UI layout of the Vertex fields, following the existing provider cards.
- Where the "From the N records shown" caption lives (AnswerCard or ChartView prop).

## Calls made after the builder check (mine, check them)

- Default region `global`, because it is the region most sure to serve current Gemini models; Jakarta can be typed if data must stay in Indonesia.
- Token signed with Node `crypto`, no Google library, so nothing new to install on the server.
- Identifier column chosen by field name on the chatbot side, so the agent stays unchanged.

## Testing

- Unit: Vertex settings validation and sealing; token cache refresh; provider builds the right URL and model name; no secret in logs or responses.
- Unit: record chart validation (bad ref, missing column, non-numeric values, top N, Report chart precedence).
- Unit: context includes capped identifiers and notes; nothing beyond 10 per table.
- Live: with the user's service account, one chat question and one agent question on Vertex.
