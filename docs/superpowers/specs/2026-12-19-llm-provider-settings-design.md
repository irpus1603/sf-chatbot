# Admin-selected AI model (LLM provider settings): design

Date: 2026-12-19. Builds on `2026-12-19-leadership-report-chatbot-design.md`.

## Intent

Today the server reads one AI provider, model and key from `.env` at start-up. The user wants an admin to choose the model on a page, from five provider options. Everyone then uses that model. Why: compare models during the pilot and switch without logging into the server or restarting the app.

## Goals

- Five provider options:
  - `openai`;
  - `anthropic` (Claude);
  - `gemini`;
  - `deepseek`;
  - `custom`: any OpenAI-format API at an address the admin gives, such as a self-hosted model or a company gateway.
- An admin-only Settings page. For each provider the admin can:
  - enter an API key, which can be written but never read back;
  - enter a model name;
  - enter a base URL, for `custom` only;
  - test the provider;
  - mark one provider as the **active** one.
- The active choice applies to every user on their next question, with no restart.
- Users see which model answered ("Answered by Claude · <model>") and have no picker.
- The app starts and sign-in works even when no AI model is configured. Today missing `LLM_*` values crash sign-in with a 500.

## Non-goals

- A model choice per user, or users bringing their own keys.
- Usage or cost tracking, rate limits per provider, automatic fallback to a second provider.
- Changing the orchestrator, tools, number guarantee or prompts. A provider is only a way to send the same messages.

## Anti-goals (a failure even if it works)

- An API key ever reaching a browser after it is saved, or appearing in a log, an error message or the session notes.
- A non-admin able to read or change the settings, or to use the Test endpoint.

## Constraints

- Keep the existing `LlmProvider` interface (`complete(messages, tools) → LlmTurn`) and the two adapters: `anthropic.ts`, and `openaiCompat.ts` built on the openai SDK.
- Secrets at rest use the existing `seal` / `open` (AES-256-GCM, `TOKEN_ENC_KEY`), in `DATA_DIR` with mode 600 for files and 700 for folders, like the token store.
- Next.js 16 App Router conventions as in the repo (`src/proxy.ts`, `[locale]` routes, next-intl EN and ID, glass design tokens).
- The org rule: no customer PII in logs. Settings logs carry the provider and model only.

## Approaches considered

- **A. Admin settings page, keys entered on the page and stored encrypted on the server (chosen by the user).** Switching is instant and needs no server access. Keys cross the browser once over HTTPS. Anyone with an admin account can change the provider.
- B. Keys in the server `.env`, with the page only choosing among configured providers. Keys never touch a browser, but adding or rotating one needs server login and a restart. Rejected: SSH to the production server is awkward, and the pilot wants quick comparison.
- C. A model picker for every user. Rejected by the user: only the admin chooses.

## Design

### Providers

| id | Adapter | Base URL | Key |
|---|---|---|---|
| openai | openaiCompat | SDK default | required |
| anthropic | anthropic | SDK default | required |
| gemini | openaiCompat | `https://generativelanguage.googleapis.com/v1beta/openai/` (Google's OpenAI-compatible endpoint; confirm with a live key in the Test step) | required |
| deepseek | openaiCompat | `https://api.deepseek.com` (as today) | required |
| custom | openaiCompat | admin-entered, `http` or `https` | optional (an empty key is sent as the placeholder `none`, because the SDK requires a value) |

The model name is free text, with an example placeholder per provider. Model lists change too often to hard-code.

`getProvider(sel: LlmSelection)` replaces `getProvider(cfg)`, where `LlmSelection = { provider, model, apiKey, baseUrl? }`.

### Where settings live

- File: `DATA_DIR/settings/llm.json`. The folder is 700 and the file 600. Writes are atomic: write a temporary file, then rename it.
- Shape: `{ version: 1, active: ProviderId | null, providers: { [id]: { model, baseUrl?, keySealed?, keyLast4?, updatedAt, updatedBy } } }`. `keyLast4` is shown as "•••• abcd". `updatedBy` is the Salesforce user id.
- **Effective selection:** the settings file's active provider, if it has a model, and a key unless it is `custom`. Otherwise the `.env` `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY`, which become optional and accept the five ids, plus `LLM_BASE_URL` for `custom`. Otherwise **none**.
- Production runs one app process (systemd) with a persistent `DATA_DIR` (`/opt/sf-chatbot/data`). A file on disk is therefore the single source of truth. Several instances or serverless hosting would need a different store, which is out of scope.
- The file is read on every chat request. It is small, and reading it each time makes changes immediate. A file that can't be read or decrypted, for example after `TOKEN_ENC_KEY` was rotated, counts as no settings file. It is logged without contents and left in place for the admin to re-enter.

### No model configured

`loadConfig` no longer requires the `LLM_*` values. When the effective selection is none, `/api/chat` answers with a new error code `LLM_NOT_CONFIGURED`. It is added to `ErrorCode` in `src/server/types.ts`, the client message map and both message files. The error codes have no outside consumer. The chat shows "No AI model is set up yet. Ask an administrator." in EN and ID. Sign-in, Reports and the Settings page still work.

### Who is an admin

- `ADMIN_USERS` in `.env` is a comma-separated list. Each entry is a Salesforce **username**, compared without regard to case, or a Salesforce **user id** of 15 or 18 characters. The id is the fallback that always works.
- The app's OAuth scopes are only `api` and `refresh_token`, so `userinfo` is not guaranteed to return `preferred_username`.
- At sign-in the app therefore gets the username with the `api` scope it already has: a REST query `SELECT Username FROM User WHERE Id = '<userId>'`. It keeps the username in the encrypted token file. If that lookup fails, sign-in still succeeds. The username is stored empty, a warning with no username is logged, and only an id entry in `ADMIN_USERS` can make that user an admin.
- `isAdmin(cfg, userId)` matches the user id, or the stored username.
- Users signed in before this change are matched by user id at once, and by username after their next sign-in. This is accepted for the pilot, so no backfill is needed.
- An empty `ADMIN_USERS` means there are no admins, and the Settings page is unreachable.
- Admin rights are checked on the server for the page and for every admin API call. Hiding the link is only cosmetic.

### Admin API (Route Handlers, admin only, 403 otherwise, 401 when signed out)

- `GET /api/admin/llm`: for each provider, model, baseUrl, `hasKey`, `keyLast4`, updatedAt; plus `active` and the effective source (`settings` | `env` | `none`). Never a key.
- `PUT /api/admin/llm`: body `{ provider, model?, baseUrl?, apiKey?, clearKey?, makeActive? }`.
  - The body is validated with zod. The model has 1–200 characters and no control characters. The base URL must parse as an http(s) URL and is only allowed for `custom`.
  - `apiKey` is sealed and its last 4 characters kept.
  - `makeActive` is refused unless the provider is complete: a model, a base URL for `custom`, and a key except for `custom`.
  - A failed or missing Test does not block `makeActive`. The page shows a warning instead, because providers have temporary outages.
  - Concurrent admin saves: last write wins. This is accepted, since a pilot has one or two admins.
- `POST /api/admin/llm/test`: body `{ provider }`. It tests the **saved** values only, so an unsaved key is never sent to a URL that was only just typed. The page saves first and then tests.
  - It sends one tiny `complete()` call ("Reply with OK") with one dummy tool, then reports ok or the provider's error class: auth, model not found, timeout, or does not support tool calls.
  - The error text is sanitised so that no key is echoed.
- Cross-site protection: the cookies are SameSite=Lax. In addition, the PUT and POST routes require `Content-Type: application/json`, and an `Origin` header equal to the app origin when one is present.
- Audit log line on each change: `{ event: 'llm_settings', userId, provider, model, changed: ['model','key','active'] }`. It has no key and no username. The Salesforce user id is an internal identifier, as in the existing request log, not customer data.

### Settings page

- Route `/[locale]/settings` inside the `(app)` group. For a non-admin the server renders "not found".
- The Sidebar shows a "Settings" link only when the session user is an admin. `/api/reports`, or a small `/api/me`, returns `isAdmin`.
- Layout: one glass card per provider, in the order OpenAI, Claude, Gemini, DeepSeek, Custom. Each card has:
  - Model (a text input with a placeholder example);
  - Base URL (Custom only);
  - API key, a password input that is empty after save and shows "Saved •••• abcd", with "Replace" and "Remove";
  - "Test" with a result line;
  - "Save".
- A radio button "Use for everyone" on each complete card. A banner at the top shows "Active: Claude · <model>" or "Using the server default from .env" or "No model set".
- EN and ID strings in `messages/*.json`.

### Chat

- `/api/chat` resolves the effective selection for each request and passes `getProvider(selection)` to `answerQuestion`.
- The final answer event gets `model: { provider, model }`. The message shows a small muted "Answered by <Provider> · <model>" line.
- The request log gains `provider` and `model`.

## Testing

- **Unit tests:**
  - effective-selection rules (settings over env over none; an incomplete active provider falls through);
  - seal and round-trip, last-4 handling, a corrupt file treated as absent;
  - `isAdmin` (case-insensitive, empty list);
  - zod validation of PUT bodies;
  - `getProvider` base URL and adapter per provider;
  - Test-endpoint error mapping and key redaction.
- **Route tests:** 401 when signed out, 403 for a non-admin, the GET never contains a key, PUT then GET round-trip, an Origin mismatch refused, chat gives `LLM_NOT_CONFIGURED`.
- **UI test:** the Settings link is hidden for non-admins, and the model label renders.
- **Manual:** with a real key per provider, use Test and then ask one question. Gemini's OpenAI-compatible tool calling is the one to confirm.

## Rollout

- `.env`: add `ADMIN_USERS`. The `LLM_*` values are optional from now on.
- `docs/SETUP-SANDBOX.md`: a section on choosing the AI model, and the updated part E.
- Production (`salesforce.signalhub.id`) gets this with the first deploy.

## Calls I made (the builder may question these)

- Admins are identified by Salesforce username in `ADMIN_USERS`, not by Salesforce profile.
- The model name is free text, not a hard-coded list.
- `ADMIN_USERS` accepts a user id as well as a username, and the username comes from a REST query, not from `userinfo`.
- Test runs on saved values only. A failed test warns but doesn't block making a provider active.
- Custom base URLs may be `http`, for LAN gateways. Only admins can set them, so the risk of the server being used to reach other addresses is accepted for the pilot.
- Settings are read from disk on each request, with no cache.
- `.env` `LLM_*` stays as the fallback, so current setups keep working.
