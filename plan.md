# CPQ Pipeline Analytics Chatbot — Architecture Plan

Last updated: 2026-12-19

## 1. Goal

A chatbot-style analytics tool for Salesforce CPQ that lets users ask natural-language
questions about the sales pipeline (by stage, owner, region, period, etc.) and get back
answers with charts, grounded in live Salesforce data.

## 2. Architecture layers

1. Salesforce CPQ data (Opportunity, Quote, QuoteLineItem, Pipeline stage fields)
2. Hosted MCP server (data/tool access layer)
3. LLM orchestrator (intent parsing, tool calls, chart spec generation)
4. Spec validator (constrains what the LLM can ask the chart engine to render)
5. Chart engine (dumb renderer only)
6. Chat UI (embedded in Salesforce + standalone, same backend)

## 3. Data layer — Salesforce CPQ

- Access via Salesforce REST/SOQL for ad-hoc queries, Bulk API for large historical pulls.
- Consider CDC / Platform Events later if near-real-time updates become a requirement.
- The LLM must never issue raw SOQL directly — all access goes through MCP tools.

## 4. MCP layer — use Salesforce's own Hosted MCP Server

Decision: do **not** hand-build a custom MCP server from scratch.

- Salesforce Hosted MCP Servers are GA (since April 2026) and enforce per-user auth,
  field-level security, object permissions, and sharing rules on every tool call —
  this solves permission-scoping for free.
- Use the standard **SObject MCP server** for schema introspection and record queries
  (Opportunity, Quote, pipeline fields).
- Add a small number of **custom Apex-exposed MCP tools** only for pipeline-specific
  aggregations the generic SObject tool can't do in one call
  (e.g. `get_pipeline_summary(stage, owner, date_range)`).
- Do NOT use the separate Salesforce DX MCP Server (`@salesforce/mcp`) for this — that's
  for developer/CLI workflows (deploy metadata, run tests), not runtime end-user queries.
  Note: the local DX MCP server reaches end-of-life Nov 2026 — irrelevant to us since we're
  not using it, but worth remembering if anyone on the team reaches for it out of habit.

### Reports vs. schema-only

- Schema-only (SObject MCP) is enough if the chatbot builds its own ad-hoc aggregations.
- It is NOT enough if the chatbot needs to reproduce/reference existing curated Salesforce
  Reports (groupings, filters, summary formulas, chart config aren't in object schema).
- Open decision: do we need a tool that calls the Analytics REST API
  (`/services/data/vXX.0/analytics/reports`) to read existing report metadata + results,
  so answers match numbers leadership already trusts in dashboards? Or is ad-hoc
  schema-driven querying sufficient for this tool's scope?

## 5. LLM orchestrator

- Parses user NL question → selects/chains MCP tool calls → gets back structured JSON
  (never raw prose from MCP).
- Decides whether/how to visualize: picks chart type + fields, emits a **chart spec**
  (e.g. `{"type": "bar", "x_field": "stage", "y_field": "amount", "data": [...]}`).
- Stateless on data per turn — always re-queries via MCP rather than "remembering" numbers,
  so figures stay current.

## 6. Spec validator (constrained chart generation — DECIDED)

- The LLM's chart spec is NOT passed directly to the chart engine.
- A validator layer checks the spec against a fixed schema: allowed chart types
  (bar/line/pie/etc.), whitelisted field names, valid data shape.
- If validation fails, fall back to a text-only answer instead of attempting to render.
- Rationale: prevents a hallucinated or malformed spec from breaking the renderer or
  displaying wrong/misleading data.

## 7. Chart engine

- Purely a renderer: takes a validated `{type, x, y, series}` spec and draws it.
- No decision-making logic lives here — all "what to chart" intelligence is upstream in
  the LLM orchestrator (constrained by the validator).
- In-Salesforce: Lightning Web Component wrapping a chart lib (or lightning-chart).
- Standalone: Chart.js / Recharts / ECharts fed the same JSON spec.

## 8. Chat UI — embedding strategy (DECIDED: support both)

Requirement: must work embedded inside Salesforce AND as a standalone external app.

Rejected: maintaining two separate identity/embedding paths (Canvas signed-request +
separate SAML/OIDC integration) — unnecessary complexity.

**Decided approach:** one external backend (hosting MCP calls + LLM orchestrator + chart
engine), surfaced two ways:
- Embedded inside Salesforce via iframe / Lightning Out on a Lightning page or Utility Bar
- Standalone web app reachable outside Salesforce (browser, mobile)

## 9. Authentication / SSO (DECIDED)

Single OAuth 2.0 Authorization Code flow (with PKCE), one Connected App, shared by both
embedding contexts:

- **Standalone access**: user redirected to Salesforce's login/authorize page (which itself
  may bounce through the org's corporate IdP if one sits in front of Salesforce), consents
  once, redirect back with auth code → backend exchanges for access + refresh token.
- **Embedded in Salesforce**: same redirect, but resolves silently since the user already
  has an active Salesforce session in that browser tab — feels like SSO, no extra prompt.
- Connected App config: OAuth scopes `api`, `refresh_token offline_access`; redirect URIs
  registered for both the standalone callback and the embedded iframe callback.
- Backend stores refresh token server-side (encrypted, keyed to user); issues its own
  lightweight session cookie/JWT to the browser — frontend never handles Salesforce tokens
  directly.
- Security: set a shorter session timeout / high-assurance session policy on the Connected
  App specifically for the standalone path (more likely used on an unmanaged device) given
  this tool surfaces CPQ pricing/pipeline data.

## 10. Open questions / next steps

- [ ] Decide whether Analytics REST API (existing Reports) integration is in scope for v1,
      or ad-hoc schema-driven querying is sufficient.
- [ ] Define the exact custom Apex MCP tool(s) needed beyond the standard SObject server
      (e.g. pipeline summary aggregation).
- [ ] Define the validator's fixed chart-spec schema (allowed types, field whitelist).
- [ ] Confirm whether org already has a corporate IdP in front of Salesforce (affects the
      OAuth authorize redirect's first hop, not the overall design).
- [ ] Decide relationship to the separate Salesforce agentic framework project — can they
      share one backend with two MCP tool sets (read-only pipeline analytics here,
      write/modify tools there)?
