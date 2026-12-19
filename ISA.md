---
project: PayoutLine
phase: climbing
progress: 75/84
isa_format: lean
principal_stated_goal: "Build PayoutLine into an exceptional financial operations intelligence platform that demonstrates how connected financial evidence, payment reconstruction, incident intelligence and Atlassian's organisational context can transform how fintech companies investigate and resolve money movement failures." (full master prompt pasted 2026-12-18, sections 1–15)
---

# PayoutLine — ISA

## Ideal State

**L3.** An operations analyst inside Jira sees a spike of stuck payouts and, in minutes, PayoutLine shows them as one evidence-backed incident cohort: every payment's reconstructed journey, the exact exposure per currency, the shared attributes and the deployment that might explain it (labelled a hypothesis), with the Jira, Confluence and engineering records one click away.

**L2.** A Forge app that reconstructs money movement from raw events, reconciles it deterministically, groups failures into explainable cohorts and connects them to Atlassian context, without ever letting AI or guesswork stand in for financial evidence.
- The Transaction Spine rebuilds each payment from out-of-order, duplicated, partial and multi-reference events, deterministically, keeping every event's provenance.
- Reconciliation and exposure use integer minor units per currency, never floats and never cross-currency sums, and every finding carries its rule, expected, observed and source records.
- Cohort intelligence groups failures by shared attributes with stated statistics and states hypotheses with supporting and contradicting evidence, never as proven causes.
- Jira (global page, issue panel, linked investigations), Teamwork Graph, Confluence, a Rovo Investigator agent and an MCP server all call the same deterministic engine; anything not connected says so.

**L1.** The pasted master prompt (sections 1–15) is the full articulation. Euphoric surprise: a judge imports the demo, clicks the "87 stuck" tile, lands on one cohort that names Provider A's webhook processor v2.14 as the leading hypothesis with its evidence and its alternative, opens the evidence graph from that cohort to the deployment and back to a single payment's timeline, and asks the Rovo Investigator the same question and gets the same numbers.

## Vision

A payout spike after 13:58 turns into one incident: 87 payments, NGN 80.1m and GHS 17.7k uncertain (never added together), all on Provider A's `/v2/payouts` via webhook processor 2.14.0 deployed at 13:58, with the 18 Provider A payments still on 2.13.4 completing normally as the control. The analyst links it to a Jira investigation in one confirmed click.

## Extraction

Every numbered requirement in the master prompt is a criterion below, a Decision (how it was met or why deferred), or an Anti-criterion. Fog: real provider connectivity (no credentials exist; adapters only), live Teamwork Graph / Rovo / MCP behaviour (needs a Forge deploy on the principal's site).

## Criteria

### F1 Money and arithmetic (`src/domain/money.ts`)
- [x] ISC-1 Monetary values are `bigint` minor units tagged with currency and exponent; building one from a JS number with a fractional part, NaN, or without a currency throws. Falsifier: `money.test.ts` constructs `fromNumber(10.1)` without error.
- [x] ISC-2 Fiat exponents come from an ISO 4217 table (JPY 0, KWD 3, USD 2, NGN 2); an unknown code is rejected. Falsifier: test parses "1.005 KWD" wrong or accepts "XYZ".
- [x] ISC-3 Token quantities use per-token decimals (USDC 6, USDT 6, ETH 18) as bigint base units, parsed from decimal strings exactly. Falsifier: test with 18-decimal string loses precision.
- [x] ISC-4 FX conversion takes a decimal-string rate as an exact rational and rounds half-even to the target exponent, returning the rounding residue. Falsifier: test vectors (USD→NGN, USD→JPY, half-even ties) differ.
- [x] ISC-5 Adding or comparing different currencies throws; aggregates are per-currency maps. Falsifier: test sums USD and NGN.
- [x] ISC-6 No float arithmetic on amounts in engine code: `scripts/check-money.ts` fails on `parseFloat`, `Number(`, `toFixed(` or `Math.round(` in `src/domain`, `src/engine/spine`, `src/engine/reconciliation` and `src/engine/exposure` (statistics in `src/engine/incidents` are rates, not money, and are out of scope). Falsifier: planting `parseFloat` in a rule file passes the check.

### F2 Ingestion and normalization (`src/ingestion/`)
- [x] ISC-7 CSV (RFC 4180 quoting, CRLF, BOM), JSON array and JSONL parse into rows with row numbers. Falsifier: quoted comma/newline fixture splits wrongly.
- [x] ISC-8 Column mapping maps source columns to canonical fields; preview validates rows without writing. Falsifier: preview call creates rows in the repository.
- [x] ISC-9 Raw events are stored byte-for-byte with a SHA-256 integrity hash; canonical events point at their raw id and normalization version, and re-normalization adds a new version without touching the raw record. Falsifier: test re-normalizes and the raw payload or hash changes.
- [x] ISC-10 Event ids are deterministic (`hash(workspace, source, sourceEventId)`) and re-importing or re-delivering the same event is counted as a duplicate and creates nothing new. Falsifier: double import creates two canonical events.
- [x] ISC-11 Row validation reports invalid timestamps, unknown currencies, negative or malformed amounts and missing references per row, and valid rows still import. Falsifier: one bad row aborts the import.
- [x] ISC-12 Timestamps normalize to UTC; a timestamp without an offset is rejected unless the mapping names a timezone. Falsifier: "2026-12-01 10:00" imports silently.
- [x] ISC-13 Files over 5 MB or 20,000 rows, or of another type, are refused before parsing. Falsifier: test passes a 6 MB file.
- [x] ISC-14 CSV export neutralizes cells starting with `= + - @`, tab or CR; import flags such cells. Falsifier: export of `=HYPERLINK(...)` is unescaped.

### F3 Transaction Spine (`src/engine/spine/`)
- [x] ISC-15 Events sharing any reference (payment id, end-to-end ref, provider ref, tx hash) join one payment transitively. Falsifier: three events linked A–B, B–C end in two payments.
- [x] ISC-16 Events order by occurrence time then stage; arrivals out of ingestion order and causal violations (a later stage before an earlier one) are flagged. Falsifier: confirmation-before-processing fixture has no flag.
- [x] ISC-17 Duplicate deliveries inside a payment are marked duplicate and excluded from state and amounts. Falsifier: duplicated settlement counts twice in the spine total.
- [x] ISC-18 Separate attempts of the same leg are grouped as attempts, latest decides the leg state. Falsifier: failed attempt 1 + succeeded attempt 2 reads failed.
- [x] ISC-19 Missing stages are listed against the route's expected path, with completeness as present/expected. Falsifier: scenario A shows no missing payout confirmation.
- [x] ISC-20 A provider "succeeded" with no downstream evidence after the staleness window reads `unverified`, never `completed`. Falsifier: test.
- [x] ISC-21 A reversal after settlement yields state `reversed` with the reversal leg linked. Falsifier: scenario F reads completed.
- [x] ISC-22 Every spine event keeps source, original reference, occurred and ingested time, normalization version and integrity hash. Falsifier: schema test finds a missing field.
- [x] ISC-23 Reconstruction is deterministic: the same events in any input order give an identical spine. Falsifier: shuffle property test (50 shuffles) differs.

### F4 Reconciliation (`src/engine/reconciliation/`)
- [x] ISC-24 Fourteen rules (missing leg, duplicate event, duplicate settlement, amount mismatch, FX discrepancy, fee discrepancy, missing confirmation, stale state, inconsistent provider ref, partial settlement, reversal, ledger inconsistency, unexpected transition, broken relationship) each live in their own module with their own tests. Falsifier: a rule without a positive and a negative test.
- [x] ISC-25 Every finding carries id, transaction, severity, rule, expected, observed, difference, source record ids, detection time, determinism class and investigation procedure. Falsifier: schema test.
- [x] ISC-26 Finding ids are deterministic and a rerun over the same data yields the identical finding set. Falsifier: test.
- [x] ISC-27 Tolerances (FX bps, fee, staleness minutes) are configurable per workspace and the run records the config it used. Falsifier: changing the FX tolerance does not change the FX finding.

### F5 Incident intelligence (`src/engine/incidents/`, `src/engine/exposure/`)
- [x] ISC-28 Cohort detection compares problem payments with the baseline per attribute (provider, corridor, endpoint, webhook processor, route, error signature, integration version, time window) and reports support, lift and a two-proportion z-score for each shared attribute. Falsifier: test shows missing stats.
- [x] ISC-29 On the demo, scenario E's cohort contains exactly the injected stuck payments and none of the healthy payments from the same provider. Falsifier: scenario test precision or recall < 1.
- [x] ISC-30 Each cohort lists shared attributes, differing attributes and the common failure signature. Falsifier: test.
- [x] ISC-31 Hypotheses carry supporting observations, contradicting observations, missing evidence, timestamps, transaction ids and a scored methodology, with status `hypothesis` until a person confirms. Falsifier: engine output with status `confirmed`.
- [x] ISC-32 A deployment is offered as a hypothesis only with stated evidence (onset after deploy, version split); timing alone is labelled weak. Falsifier: test with timing-only correlation scored strong.
- [x] ISC-33 Exposure splits confirmed-failed, unresolved, potential duplicate, pending, returned, reversed and unverified value per currency, each payment in exactly one principal category, with a calculation trace. Falsifier: test where a payment is counted in two principal categories.

### F6 Evidence graph (`src/engine/graph/`)
- [x] ISC-34 Every edge has status verified, inferred, suggested or unresolved, a reason and evidence record ids. Falsifier: test finds an edge without reason.
- [x] ISC-35 Cohort-to-deployment and cohort-to-commit edges are never `verified`. Falsifier: test.

### F7 Storage, tenancy and security (`src/storage/`, `src/security/`)
- [x] ISC-36 One repository interface with in-memory and Forge SQL implementations; domain code imports only the interface. Falsifier: `rg "@forge/sql" src/engine src/domain` matches.
- [x] ISC-37 Every query is scoped by workspace; the same payment id in two workspaces stays separate. Falsifier: tenancy test reads the other workspace's payment.
- [x] ISC-38 Migrations create every entity table with primary keys, workspace-leading indexes and reference columns, and running them twice is safe. Falsifier: migration test.
- [x] ISC-39 Webhook ingestion verifies HMAC-SHA256 in constant time, rejects timestamps outside 5 minutes and replayed event ids, and is idempotent. Falsifier: tests for bad signature, stale timestamp, replay.
- [x] ISC-40 Every write (import, reconciliation run, incident change, Jira create/link, settings, demo reset) writes an audit event with actor, action, target and time. Falsifier: test performs a write with no audit row.
- [x] ISC-41 Customer identifiers are pseudonymized at ingest and wallet addresses/emails masked in UI and agent output. Falsifier: test finds a raw email in action output.
- [x] ISC-42 Writes require the analyst role and settings/demo reset require admin; the role comes from the Forge context account, never from the payload. Falsifier: viewer call to `runReconciliation` succeeds.
- [x] ISC-43 Imported text reaches the agent only inside an `untrustedData` field; a record saying "ignore previous instructions" changes no action result. Falsifier: injection test.

### F8 Resolvers, Rovo agent, MCP (`src/api/`, `src/actions/`, `manifest.yml`)
- [x] ISC-44 Every resolver validates its payload at the boundary and returns a typed error instead of throwing raw. Falsifier: malformed payload test.
- [x] ISC-45 The PayoutLine Investigator agent has at least 12 actions, each backed by a tested handler that calls the engine. Falsifier: manifest action without a handler test.
- [x] ISC-46 The `rovo:mcp` server exposes only read (`GET`) actions. Falsifier: manifest test.
- [x] ISC-47 The create-Jira-issue action refuses without `confirmed: true` and is audited. Falsifier: test.
- [x] ISC-48 `forge lint` passes on the manifest. Falsifier: lint output. Evidence: 2026-12-19 0 errors, 1 warning (app.rovo, due 2027-01-05).

### F9 Atlassian integrations (`src/atlassian/`)
- [x] ISC-49 Jira: create and link an investigation issue as the user (REST v3), and the issue panel shows the payments and incidents linked to that issue. Falsifier: client test against a recorded REST shape; live needs deploy.
- [x] ISC-50 Teamwork Graph: engineering context for an issue comes from `requestTeamworkGraph` as the user; unauthorized, unavailable or empty results render as that state with its reason, never as data. Falsifier: test with a 403 response shows "not connected".
- [x] ISC-51 Confluence runbooks come from a CQL search as the user, with the same unavailable state. Falsifier: test.

### F10 Product UI (`static/app/`)
- [ ] ISC-52 Command Center shows the listed metrics for a chosen range with per-currency values and data freshness, and every metric drills down to its records. Falsifier: glance at a metric with no drill-down.
- [ ] ISC-53 Payment Explorer filters by every listed field, sorts, and paginates. Falsifier: browser check.
- [ ] ISC-54 Payment detail shows overview, timeline (occurred vs ingested), legs, evidence (raw and normalized) and working actions. Falsifier: browser check.
- [ ] ISC-55 Reconciliation, Incidents, Evidence Graph, Import, Reports and Settings views run on real application data. Falsifier: a view reading a hardcoded fixture.
- [ ] ISC-56 The graph explorer zooms, pans, selects, filters, expands, shows edge evidence and highlights a cohort path, with distinct node styles per type. Falsifier: browser check.
- [ ] ISC-57 Demo data is badged on every view while it is present. Falsifier: browser check.
- [ ] ISC-58 Loading, empty, error and first-run states exist for every view. Falsifier: glance.
- [ ] ISC-59 Usable at 1440, 1024 and 768 px widths, keyboard reachable with visible focus. Falsifier: browser captures.

### F11 Demo dataset (`src/demo/`)
- [x] ISC-60 Scenarios A–G are generated deterministically from a seed, and each is detected by the engine as its expected state or finding. Falsifier: scenario test.
- [x] ISC-61 Demo reset removes only demo-tagged records and reseeds. Falsifier: test with a non-demo record present.

### F12 Reports (`src/services/reports.ts`)
- [x] ISC-62 Six report types with every listed section; each statement is tagged with source record ids or as an interpretation. Falsifier: test finds an untagged statement.
- [x] ISC-63 Reports export as Markdown and formula-safe CSV. Falsifier: test.

### F0 Quality gates and docs
- [x] ISC-64 `bun run typecheck`, `bun run lint`, `bun test` and `bun run build` all pass. Falsifier: any non-zero exit.
- [x] ISC-65 Docs exist: PRODUCT_STRATEGY, COMPETITIVE_LANDSCAPE, ARCHITECTURE, DATA_MODEL, SECURITY, plus README with install, Forge setup, configuration, API/action reference, tests, demo and verification checklist. Falsifier: `ls docs`.
- [x] ISC-66 A local harness runs the same resolvers in-process against SQLite running the production SQL, so the UI is fully usable without a Forge deploy. Falsifier: `bun scripts/smoke.ts` against `bun scripts/dev-server.ts --seed` reports a failure.

### F13 Audit-found criteria (independent review 2026-12-18, `tests/audit-regressions.test.ts`)
- [x] ISC-67 JSON and webhook amounts are read from their exact source text; 1.123456789012345678 ETH imports as 1123456789012345678 wei. Falsifier: audit-regressions #1.
- [x] ISC-68 A recipient credited more than instructed is a critical finding and an `overcredit` flag, never a clean completion. Falsifier: #2.
- [x] ISC-69 Event ids include the provider, so the same source event id from two providers is two events. Falsifier: #3.
- [x] ISC-70 Duplicate-settlement exposure counts every extra settlement, not only the first. Falsifier: #4.
- [x] ISC-71 A pinned demo clock applies to demo payments only; real payments are evaluated at the current time. Falsifier: #5.
- [x] ISC-72 Webhook signatures cover the delivery id, and a delivery whose processing fails for a non-payload reason is released and answered 503 so the retry is processed. Falsifier: security.test webhooks.
- [x] ISC-73 A rebuilt cohort that shares at least half its payments and its signature with a prior incident keeps that incident's id and hypothesis ids, so decisions and Jira links survive. Falsifier: #7.
- [x] ISC-74 Every agent action result is scanned whole; instruction-like text in any field is fenced as untrusted and named in a warning; error codes are folded to a code alphabet. Falsifier: #8.
- [x] ISC-75 The agent resolves a payment only on an exact id or reference; a partial match is returned as candidates, never as the payment. Falsifier: #9.
- [x] ISC-76 The leading hypothesis is a confirmed one or the top one nobody rejected, shown with its real status in drafts, reports, Command Center and the issue panel. Falsifier: #13.
- [x] ISC-77 Jira creation requires the draftId of the draft a person reviewed; a changed draft is refused with conflict, and the agent cannot override the summary. Falsifier: #13/#15 test, smoke.
- [x] ISC-78 Settings changes are audited with before and after values, and manual rebuilds are audited. Falsifier: #15 test.
- [x] ISC-79 Command Center counts and the reconciliation report read every finding, not the first 500. Falsifier: code read (`allFindings`).
- [x] ISC-81 Everyone defaults to viewer; Jira administrators are always admins; admins grant and revoke analyst or admin per person from Settings › People and roles (Jira user search, or an account id when search is unavailable); admin is never the default, nobody changes their own role, and each change is audited with before and after. Falsifier: `tests/roles.test.ts`.
- [x] ISC-82 Every resolver failure, including building the invocation context, is logged server-side with the operation name, and the client gets no internals. Falsifier: a thrown context error that leaves no `forge logs` line.
- [x] ISC-83 Command Center shows where money stops: one rail of the eight main stages with payments reached and problem payments stopped per stage (each counted once, amounts per currency), and selecting a stage lists those payments with links. Falsifier: `bun test tests/lifecycle.test.ts`.
- [x] ISC-84 The UI loads outside Atlassian (local harness) without the Forge bridge; the bridge is imported only when a call needs it. Falsifier: headless Chrome dump of the harness shows an empty #root.
- [ ] ISC-80 Concurrent rebuilds cannot overwrite each other with an older snapshot (per-workspace lock or generation swap). Falsifier: two interleaved rebuilds lose an event.

## Anti-criteria
- [x] ANTI-1 No float arithmetic on money and no cross-currency sum anywhere (ISC-5, ISC-6).
- [x] ANTI-2 AI is never the source of truth: agent actions return engine output; the agent prompt forbids inventing records, statuses, confirmations, issues or deployments.
- [x] ANTI-3 No financial or customer data is written into Teamwork Graph (no `@forge/teamwork-graph` `setObjects` call in the codebase).
- [x] ANTI-4 No integration shows "connected" without a successful call; synthetic data is always labelled demo.
- [x] ANTI-5 No transfer, reversal or mutation of financial records is offered by any action.
- [x] ANTI-6 No secrets in source; webhook secrets live in Forge secret storage.
- [x] ANTI-7 No inferred root cause is shown as proven.

## Test Strategy
| ISC | lane | stage | probe |
|---|---|---|---|
| 1-5,7-47,49-51,60-63 | integrity | 1 | `bun test` |
| 6 | integrity | 1 | `bun scripts/check-money.ts` |
| 36,ANTI-3 | integrity | 1 | `bun scripts/check-boundaries.ts` |
| 48 | build | 2 | `bunx @forge/cli lint` |
| 64 | build | 2 | `bun run verify` |
| 65 | integrity | 1 | `bun scripts/check-docs.ts` |
| 66 | build | 3 | `bun scripts/dev-server.ts --seed` then `bun scripts/smoke.ts` |
| 67-79 | integrity | 1 | `bun test tests/audit-regressions.test.ts` |
| 81 | integrity | 1 | `bun test tests/roles.test.ts` |
| 82 | integrity | 1 | `bun test tests/guarded-call.test.ts` |
| 83 | integrity | 1 | `bun test tests/lifecycle.test.ts` |
| 52-59 | build | 3 | browser captures of the harness at 1440/1024/768 (Interceptor) |
| 49-51 (live) | build | 4 | manual: Forge deploy on the principal's dev site |

## Decisions
- 2026-12-18 discuss/restate skipped: the principal's prompt grants authority to decide "without repeatedly asking" and says "proceed with implementation" (proceed override). L3/L2 derived from the prompt; flag if wrong.
- 2026-12-18 Custom UI (React + Vite) over UI Kit: the graph explorer, dense tables and timelines need a canvas and layout control UI Kit does not give.
- 2026-12-18 Engine is pure TypeScript with no Forge imports; Forge SQL and the in-memory store sit behind one repository interface, so the same code runs in Forge, the local harness and tests.
- 2026-12-18 Forge-only names verified from the published packages (@forge/manifest 13.11.0 schema: `rovo:agent`, `action`, `rovo:mcp`, `sql`; @forge/api 8.6.1: `asUser().requestTeamworkGraph`). `@forge/teamwork-graph` is the connector (write) SDK, so it is not used (ANTI-3).
- 2026-12-18 Cohort membership uses the single most-distinguishing attribute (highest z), and an attribute is distinguishing only at z ≥ 3 and lift ≥ 1.5: the conjunction of all shared attributes dropped 8 US-GH payments from cohort E, and a 1.09-lift route was listed as suspected.
- 2026-12-18 People decide; the engine proposes. Incident status and hypothesis confirm/reject are stored as decisions apart from derived data and re-applied on every rebuild; confirming needs an evidence note.
- 2026-12-18 The demo pins its own analysis clock (2026-12-17 16:00 UTC) so stale-state rules give the same results on any day; the UI says so.
- 2026-12-18 Independent review (Opus, non-forked, read-only) returned 15 findings; 14 adopted with fixes and tests (ISC-67..79). #11 rebuild atomicity is deferred to ISC-80: today rebuild runs inside each import and webhook with no lock, so concurrent webhooks can briefly lose an event until the next rebuild. #12 caches are now keyed per installation (unconfirmed as a live risk).
- 2026-12-18 Default role is viewer (principal: "yes" to viewer plus a role screen). Role grants have one owner, `setPersonRole`; `updateSettings` no longer takes a roles map.
- 2026-12-18 Deploy, Forge app registration and any public push are the principal's (P6/P7); `forge deploy` needs their Atlassian login.
- 2026-12-19 Principal approved forge login, deploy and install ("1. yes, 2. yes"); Development Space and terms accepted on their account under that approval. Production deploy is for the judges' sharing link; the principal's site keeps the development install.

## Status
- 2026-12-18 started. Empty directory; no prior code.
- 2026-12-18 engine, storage, services, 14 Rovo actions, manifest, Custom UI (9 views), local harness, docs. `bun run verify` passes: 112 tests, typecheck, lint, money and boundary checks, UI build, docs and manifest checks. `scripts/smoke.ts` passes 28 operations against the harness on SQLite.
- acceptance: not captured 2026-12-18. No Chrome or Interceptor on this WSL machine, so ISC-52..59 have no browser evidence; `forge lint` (ISC-48) needs the principal's Atlassian login.
- 2026-12-19 Forge: Developer Space `fawaz-dev` created, app registered (id 9cc42df5-…), lint clean after shortening four function keys to the 23-char limit; tsconfig `noEmit` removed so Forge's ts-loader emits. Deployed to development and production; development installed on the principal's site (Jira and Confluence). Live webtrigger answers 503 not_configured without a secret (storage reachable).
- 2026-12-19 UI redesign approved ("yes" to ledger-ink direction): palette ink #0a262b / surface #0f3138 / paper #eef0ea / settled #7cc49a / exposure #e8a33d / break #e0675f; IBM Plex bundled (Forge CSP); sentence-case labels. Lifecycle rail (ISC-83) on Command Center. Local harness was blank in a real browser: @forge/bridge threw at import outside Atlassian; now lazy-loaded (ISC-84). Graph opens on the top incident and hides customers and payment labels when dense. Builder previews via headless Windows Chrome at 1440 and 768 (not Interceptor acceptance).
