# Sandbox setup

For the Salesforce admin (parts A to D) and the developer (parts E to H). The pilot runs against the sandbox only. The chatbot is read-only: it never writes to Salesforce and never asks for a Salesforce password.

## A. Create the app in Salesforce (admin)

> **Sandbox status (2026-12-19):** done. The External Client App "AI Chatbot Leadership" was deployed from `deploy/salesforce/` with all three callback URLs below, and the authorize endpoint accepts them. This org blocks new *Connected Apps*, so use an External Client App. The Reports folder "AI Chatbot – Leadership" (view access for all internal users) holds 8 copies of leadership Reports with chatbot Descriptions; its definition is in `deploy/salesforce/force-app/main/default/reports/`. To redeploy or change callbacks, edit `deploy/salesforce/` (set the contact email first) and run `sf project deploy start -d force-app -o <alias>` from that folder.

Use an External Client App (preferred) or a Connected App. Setup, then App Manager (or External Client App Manager), then New.

1. Name it "AI Chatbot Leadership" and set a contact email.
2. Turn on OAuth settings.
3. Callback URLs, one per line:
   - `http://localhost:3000/api/auth/callback` (developer machine);
   - `https://<LAN IP>:3000/api/auth/callback` when colleagues open the app on the office network (see "Network access" in part G), for example `https://192.168.18.16:3000/api/auth/callback`;
   - `https://<domain>/api/auth/callback` for a hosted pilot.
   Salesforce accepts plain `http` only for `localhost`. `SF_CALLBACK_URL` in `.env` must equal one of these exactly.
4. Selected OAuth scopes: `api` (Manage user data via APIs) and `refresh_token` (Perform requests at any time). Nothing else.
5. Require Proof Key for Code Exchange (PKCE): on. Do not enable the client credentials or JWT flows. A client secret is not used.
6. Save. Salesforce can take a few minutes to activate the app.
7. Copy the **Consumer Key** and give it to the developer through a private channel. It goes into `SF_CLIENT_ID` in `.env` (part E). Do not post it in chat rooms or commit it.

## B. Report folder and Reports (admin)

The chatbot only sees Reports inside the folder named in `CHATBOT_FOLDERS` (default `AI Chatbot – Leadership`, with an en dash).

1. Reports tab, then New Folder. Name: `AI Chatbot – Leadership`.
2. Share the folder with the pilot users (a public group or the users) as **Viewer** (read-only). Nobody else needs access.
3. Save these 5 Reports in the folder. Each must be a Summary or Matrix Report (Tabular and Joined Reports are not supported):
   - Revenue per Service
   - Revenue per Detail Service
   - Potential Revenue per Order Date
   - Status Order Count
   - Revenue by Product
4. Open each Report, then Edit, then Properties, and write a short **Description**. The chatbot reads it to choose the right Report, so state in plain words what the Report answers and any business terms it defines. Example: "Revenue grouped by service. Use for questions about revenue per service or product line." Do not put customer names or figures in the description.
5. Keep the Reports' own filters as they should be. The chatbot only overrides the standard date filter and adds extra filters; it never removes a Report's filters or changes its groupings. Give each Report a standard date field (for example Order Date) so period questions work.
6. Check that every pilot user can open every Report in the folder (folder access plus access to the underlying objects and fields).

## C. API access for pilot users (admin)

1. Each pilot user needs the **API Enabled** system permission. Add it to their profile or, better, to a permission set assigned to them.
2. If the org restricts connected apps, set the app's policy to allow the pilot users (Permitted Users: admin-approved, then assign the profile or permission set).

## D. Information for the developer

Send the developer: the Consumer Key, the sandbox login URL, the exact folder name, and the list of pilot users.

## E. Configure `.env` (developer)

1. Copy `.env.example` to `.env`. Never commit `.env`.
2. Fill in the variables:

| Variable | Value |
| --- | --- |
| `SF_LOGIN_URL` | Sandbox URL, `https://b2b-io--cpqpro.sandbox.my.salesforce.com` |
| `SF_CLIENT_ID` | Consumer Key from part A |
| `SF_CALLBACK_URL` | `http://localhost:3000/api/auth/callback` (must match the app exactly) |
| `SF_API_VERSION` | `v62.0` |
| `SF_BIN` | Path or name of the Salesforce CLI, default `sf` |
| `CHATBOT_FOLDERS` | `AI Chatbot – Leadership` (comma-separated for several folders) |
| `DATA_DIR` | Where encrypted tokens and each user's `sf` home are stored, default `./.data`. Must be readable only by the app's OS user (see "Token storage" below) |
| `SESSION_SECRET` | Random string, at least 32 characters: `openssl rand -base64 48` |
| `TOKEN_ENC_KEY` | Base64 of exactly 32 random bytes: `openssl rand -base64 32` |
| `ADMIN_USERS` | Optional. Comma-separated Salesforce usernames or user ids (15 or 18 characters) of the people who may choose the AI model. Empty means nobody is admin |
| `LLM_PROVIDER` | Optional fallback: `openai`, `anthropic`, `gemini`, `deepseek`, `sahabat` or `custom` |
| `LLM_MODEL` | Optional fallback: model name for that provider |
| `LLM_API_KEY` | Optional fallback: API key for that provider |
| `LLM_BASE_URL` | Optional, only for `custom`: base URL of an OpenAI-compatible API |
| `CURRENCY` | `IDR` |

Empty values fall back to the defaults where one exists. `SF_CLIENT_ID`, `SF_CALLBACK_URL`, `SESSION_SECRET`, and `TOKEN_ENC_KEY` are required. The `LLM_*` variables are optional: an admin can choose the model in the app (see "Choose the AI model (admin)"), and `.env` is the fallback when none is chosen there.

3. The Salesforce CLI (`sf`) must be installed and on the PATH of the server process (or set `SF_BIN`). It is used only to run Reports for the signed-in user.

## Choose the AI model (admin)

Admins pick the model that answers everyone's questions on the Settings page (`/settings`, the Settings link in the sidebar).

- **Who is admin:** the users listed in `ADMIN_USERS` (usernames or user ids). Everyone else does not see the link, and the page and its API return not found or forbidden.
- **After being added by username:** sign out and sign in once, so the app learns your username.
- **Set it up:** on a provider's card enter the model and the API key, then Save, then Test, then Use for everyone. For Custom (any OpenAI-compatible API) also enter the Base URL; its key is optional.
- **Where keys live:** encrypted in `DATA_DIR/settings`, never shown again after saving (only the last four characters). Replace or Remove a key on its card.
- **Rotating `TOKEN_ENC_KEY`:** saved keys can no longer be read. The page then shows a warning and chat uses the `.env` fallback. Enter the keys again.

## F. Choosing the LLM provider, and the DeepSeek check

The model sees Report names, descriptions, grouping labels and the grouped totals needed to write an answer. Grouping labels can contain customer names.

Before choosing DeepSeek, either by setting `LLM_PROVIDER=deepseek` in `.env` or by selecting it in the admin Settings page, get written sign-off from security and data protection on:

1. Where DeepSeek processes and stores the data (data residency), and whether that is allowed for this org's customer data.
2. Whether API inputs are retained or used for training, and the retention period.
3. The contract or data processing terms that apply to the API (not the consumer app).
4. Whether the hosted API or a self-hosted model is intended.

Without that sign-off use `openai` or `anthropic`.

The same rule and the same data-residency check apply to Gemini and to any Custom endpoint, whether chosen in `.env` or in Settings. Any admin can pick these providers in Settings, and the requests can carry report labels that include customer names. For a Custom endpoint, the base URL usually needs the `/v1` path (for example `https://host/v1`), because the SDK appends `/chat/completions` to it.

**Sahabat** is the company's self-hosted model endpoint (`https://sahabat.signalhub.id/v1`, OpenAI-compatible, on the same server as the chatbot), the one the cpaas portal uses. Requests stay on company infrastructure. In Settings, choose Sahabat, set the model to `sahabat-llm`, and paste an API key for the endpoint (one of its `API_KEYS`; the same kind of key the portal uses). Then Save, Test, Use for everyone. In `.env`: `LLM_PROVIDER=sahabat`, `LLM_MODEL=sahabat-llm`, `LLM_API_KEY=<key>`. It is a 9B model: check its answers with the eval below before relying on it.

## G. Start the app

1. `pnpm install`
2. `pnpm dev`
3. Open `http://localhost:3000/en` (Bahasa Indonesia: `/id`).
4. Sign in with Salesforce on Salesforce's own page. The first sign-in asks the user to approve the app.

### Network access (open the app by IP address)

`pnpm dev` and `pnpm start` serve `http://localhost:3000` only. To let colleagues on the same network open the app, serve it over HTTPS on all interfaces. HTTPS is required: the sign-in cookies are `Secure`, and browsers only relax that for `localhost`.

1. `pnpm cert:lan` creates a self-signed certificate in `.data/certs/` (git-ignored) for `localhost`, `127.0.0.1` and every IPv4 address of this machine. Add other names as arguments, e.g. `pnpm cert:lan chatbot.local`. Run it again whenever the machine's IP changes.
2. In `.env`, set `SF_CALLBACK_URL=https://<LAN IP>:3000/api/auth/callback` and ask the admin to add that URL to the app (part A, step 3).
3. `pnpm start:lan` builds the app and serves it on `https://0.0.0.0:3000` (`pnpm serve:lan` skips the build). `HOST`, `PORT`, `LAN_CERT` and `LAN_KEY` override the defaults. It prints every address it can be reached on.
4. Everyone opens `https://<LAN IP>:3000/en`. Sign-in always runs on the `SF_CALLBACK_URL` address: a visitor on `localhost` or another address is sent there first, because Salesforce returns to that exact URL.
5. macOS firewall: the first start may ask whether `node` may accept incoming connections. Allow it (System Settings > Network > Firewall > Options), otherwise other devices can connect but never get a page.
6. The certificate is self-signed, so each browser warns once. To remove the warning, install `.data/certs/lan.crt` as trusted on the colleague's device. Never share `lan.key`.
7. Give this machine a fixed address (a DHCP reservation on the router), or the callback URL breaks when the IP changes.

### Server deployment (https://salesforce.signalhub.id)

The app runs as a systemd service on `127.0.0.1:3110` (3100 is already taken on this server); the server's existing Caddy is the only public entry and handles HTTPS (Let's Encrypt, automatic renewal). Files: `deploy/sf-chatbot.service`, `deploy/Caddyfile.salesforce.signalhub.id`. Deployed on 2026-12-20.

- SSH: `ssh -p 5617 ubuntu@103.67.43.61` (port 22 is not reachable from outside).
- Layout (all owned by the system user `sfchatbot`, no system packages installed):
  - `/opt/sf-chatbot/app`: the code (from `git archive main`; the server has no git checkout and no GitHub credentials).
  - `/opt/sf-chatbot/tools`: private Node 24 (`tools/node`), pnpm (`tools/pnpm`), Salesforce CLI (`tools/sfcli`).
  - `/opt/sf-chatbot/.env` (mode 600): `SF_CALLBACK_URL=https://salesforce.signalhub.id/api/auth/callback`, `SF_BIN=/opt/sf-chatbot/tools/sfcli/node_modules/.bin/sf`, `DATA_DIR=/opt/sf-chatbot/data`, `PATH=/opt/sf-chatbot/tools/node/bin:/usr/local/bin:/usr/bin:/bin`, its own `SESSION_SECRET` and `TOKEN_ENC_KEY`, plus the Salesforce, `ADMIN_USERS` and `LLM_*` values.
  - `/opt/sf-chatbot/data` (mode 700): tokens, `sf` homes, LLM settings.
- Caddy: the site file is `/etc/caddy/sites/salesforce.caddy` (the main Caddyfile imports `/etc/caddy/sites/*.caddy`). Validate with the env file loaded, or an unrelated site fails validation:
  `sudo bash -c 'set -a; . /etc/caddy/caddy.env; set +a; caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile'`, then `sudo systemctl reload caddy`. A refused reload keeps the old config running.
- Status and logs: `systemctl status sf-chatbot`, `sudo journalctl -u sf-chatbot -f`.

Update to the current `main` (run on the Mac, from the repo):

```
git archive --format=tar main | ssh -p 5617 ubuntu@103.67.43.61 'sudo -u sfchatbot tar -x -C /opt/sf-chatbot/app'
ssh -p 5617 ubuntu@103.67.43.61 'sudo -u sfchatbot -H env HOME=/opt/sf-chatbot PATH=/opt/sf-chatbot/tools/node/bin:/usr/bin:/bin bash -c "cd /opt/sf-chatbot/app && ../tools/pnpm/node_modules/.bin/pnpm install --frozen-lockfile && ../tools/pnpm/node_modules/.bin/pnpm build" && sudo systemctl restart sf-chatbot'
```

Check: `https://salesforce.signalhub.id/en/login` loads with a valid certificate, and sign-in returns to the domain. Files deleted from the repo are not removed from `/opt/sf-chatbot/app` by this update; remove them by hand if they matter.

### Token storage and remaining exposure

- Refresh tokens are stored encrypted (AES-256-GCM, key `TOKEN_ENC_KEY`) in `DATA_DIR/tokens`.
- To run Reports, each user gets an isolated `sf` home in `DATA_DIR/sfhome/<hash>`. The Salesforce CLI keeps the user's current **access token** there (the generic Unix keychain, `SF_USE_GENERIC_UNIX_KEYCHAIN`). The CLI encrypts it with a key file that sits in the same folder, so in effect anyone who can read that folder can read the token.
- That access token is valid at most until the org's session timeout, and only while the user is signed in: sign-out deletes the user's token file and the whole `sf` home, and so does a revoked or expired refresh token.
- Therefore `DATA_DIR` must be owned by, and readable only by, the OS user that runs the app (`chmod 700`), on a disk that is not shared or backed up to a less protected place. The app creates its own folders with mode 700 and its own files with mode 600.
- Rotating `TOKEN_ENC_KEY` signs every user out (their stored tokens can no longer be read and are removed).

## H. Troubleshooting

| Message or code | Likely cause and fix |
| --- | --- |
| `NO_ACCESS` | The user cannot see the Report or its folder, the Report is not in `CHATBOT_FOLDERS`, or the user lacks API Enabled. Check folder sharing (part B) and the permission (part C). Names must match exactly, including the en dash. |
| `SESSION_EXPIRED` | The session lasts 4 hours, or the refresh token was revoked or the app policy changed. Sign in again. If it repeats immediately, check the app's refresh token policy and that the scope `refresh_token` is selected. |
| `SF_UNAVAILABLE` | Salesforce did not answer or returned an error: sandbox refresh or maintenance, API limits, a wrong `SF_LOGIN_URL`, or a failing Report. Open the Report in Salesforce to confirm, then retry. |
| `sf` CLI not found | Install the Salesforce CLI, make sure `sf --version` works in the same shell that starts the app, or set `SF_BIN` to the full path. |
| Login error `redirect_uri_mismatch` | `SF_CALLBACK_URL` differs from the callback URL in the app. They must be identical. |
| Login error `invalid_client_id` or app not found | Wrong `SF_CLIENT_ID`, or the app is not active yet (wait a few minutes). |
| `AUTH_ERROR` (login page: "not set up correctly") | Salesforce's token endpoint refused the app itself, not the user: wrong `SF_CLIENT_ID` or `SF_CALLBACK_URL`, or a connected app policy. The server log has `auth_callback_failed` with the code only. Check part A and part E. |
| `NO_MATCH` for a reasonable question | The Report descriptions do not mention the term. Improve the description (part B step 4). |
| `LLM_ERROR` | Wrong `LLM_API_KEY` or `LLM_MODEL`, provider outage, or the model did not follow the tool protocol. Try another model. |

## Eval: LLM test set

`evals/leadership-questions.json` holds 15 questions (8 English, 7 Indonesian) with the expected Report and date literal. At least 2 expect "no matching Report". `pnpm eval` runs the real orchestrator, real LLM and real Salesforce tools, and scores the Report chosen and the date literal used. It exits non-zero below 80%.

Setup: sign in once through the app as a pilot user (this stores that user's encrypted tokens in `DATA_DIR`), then find that user's Salesforce user id: in Salesforce open Setup, Users, the user record; the 18-character id (starting `005`) is in the page URL. Node 22 or later is required (`.env` loading uses `--env-file-if-exists`).

```
EVAL_USER_ID=<salesforce user id> pnpm eval
EVAL_USER_ID=<salesforce user id> pnpm eval --provider openai
EVAL_USER_ID=<salesforce user id> pnpm eval --provider anthropic
EVAL_USER_ID=<salesforce user id> pnpm eval --provider deepseek
```

- `.env` is read automatically. `--provider` replaces `LLM_PROVIDER` only: `LLM_MODEL` and `LLM_API_KEY` still come from the environment, so set them for that provider when running the command, for example `LLM_MODEL=<model> LLM_API_KEY=<key> pnpm eval --provider anthropic`.
- Exit codes: 0 = accuracy at least 80%; 1 = accuracy below 80%; 2 = setup problem (missing or invalid config, no `EVAL_USER_ID`, or no stored tokens; config errors list the variable names only); 3 = unexpected error.
- Each question runs in its own `locale` (`en` or `id`) from the test set file.
- Output per question: the question, expected Report and literal, chosen Report and literal, PASS or FAIL, then total accuracy. It never prints report rows, figures, labels or answer text.
- The scoring logic is unit tested without network access: `pnpm test src/eval`.

## Eval results

**Pending.** Not run yet: this needs the Connected App, a signed-in pilot user and an LLM API key. After running, record here, per provider:

| Provider | Model | Date | Passed / 15 | Accuracy | Failed questions (text only) |
| --- | --- | --- | --- | --- | --- |
| openai | | | | | |
| anthropic | | | | | |
| deepseek (only after the part F sign-off) | | | | | |

Target: at least 80% for the provider chosen for the pilot.

## End-to-end check

**Pending.** Needs the same prerequisites. Steps:

1. `pnpm dev`, open `http://localhost:3000/en`, sign in as a pilot user.
2. Ask the first 3 eval questions: "Revenue per service this quarter", "Jumlah order per status kuartal lalu", "Which product sold most YTD?".
3. For each, open the footer link to the Report in Salesforce, set the same period, and compare. The headline figure and each bar must equal the Salesforce totals for that period.
4. Record here: per question, the headline and bars versus the Salesforce totals, match yes or no, and the screenshots (store them outside git or with customer names hidden). Do not paste customer names.

| Question | Report | Period | Headline matches | Bars match | Screenshot |
| --- | --- | --- | --- | --- | --- |
| Revenue per service this quarter | | | | | |
| Jumlah order per status kuartal lalu | | | | | |
| Which product sold most YTD? | | | | | |

## Per-user `sf` runner integration test

**Unverified.** This procedure has not been run successfully. The access token that `sf org display` shows for a locally logged-in alias did not work here: `sf org login access-token` rejected it (401), so the test could not run with it. Prefer checking the per-user runner through the app instead: sign in two pilot users through the app (two browsers) and ask each the same question; each answer must match what that user sees in Salesforce. The steps below are kept for reference only.

`src/server/sf/cli.integration.test.ts` runs two pilot users at the same time through the real `sf` CLI and checks that each sees its own username. It is skipped unless both tokens are set.

1. Sign in two different pilot users with the Salesforce CLI (for example `sf org login web -a pilotA`, then `-a pilotB`, each as a different user).
2. Read each access token: `sf org display -o pilotA --json` and `sf org display -o pilotB --json`. The token is at `result.accessToken`.
3. Run, with the usual config env vars (`SF_CLIENT_ID`, `SESSION_SECRET`, ... see `.env.example`) also set:

```
SF_IT_TOKEN_A=<token A> SF_IT_TOKEN_B=<token B> pnpm test src/server/sf/cli.integration.test.ts
```

Optional: `SF_IT_INSTANCE_URL` (default: the sandbox URL). Access tokens expire, so fetch them right before the run. Never commit or log them.
