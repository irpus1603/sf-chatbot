# Sandbox pilot setup

## Per-user `sf` runner integration test

`src/server/sf/cli.integration.test.ts` runs two pilot users at the same time through the real `sf` CLI and checks that each sees its own username. It is skipped unless both tokens are set.

1. Sign in two different pilot users with the Salesforce CLI (for example `sf org login web -a pilotA`, then `-a pilotB`, each as a different user).
2. Read each access token: `sf org display -o pilotA --json` and `sf org display -o pilotB --json`. The token is at `result.accessToken`.
3. Run, with the usual config env vars (`SF_CLIENT_ID`, `SESSION_SECRET`, ... see `.env.example`) also set:

```
SF_IT_TOKEN_A=<token A> SF_IT_TOKEN_B=<token B> pnpm test src/server/sf/cli.integration.test.ts
```

Optional: `SF_IT_INSTANCE_URL` (default: the sandbox URL). Access tokens expire, so fetch them right before the run. Never commit or log them.
