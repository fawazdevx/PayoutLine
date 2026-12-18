# PayoutLine

Financial incident intelligence for money movement, built on Atlassian Forge.

When payouts stall, fail or settle twice, the people who have to answer for it are scattered across a provider dashboard, a ledger export, a Slack thread and a Jira board. PayoutLine reconstructs every payment from the events your providers, ledger and engineering systems actually emitted, reconciles them with deterministic rules, groups correlated failures into incidents with explainable statistics, and keeps every conclusion traceable to the records behind it. It runs inside Jira, and a Rovo agent can investigate with it.

It is not a payment dashboard, a chatbot or a ledger. It moves no money.

## What it does

- **Transaction spine.** Rebuilds each payment from out-of-order, duplicated, retried and partially missing events across funding, authorization, ledger, FX, stablecoin settlement, payout and recipient stages. Every event keeps its source, raw-record hash and arrival time.
- **Reconciliation.** Fourteen deterministic rules (missing legs, duplicate events and settlements, amount, FX and fee discrepancies, missing confirmations, stuck states, provider-ref conflicts, partial settlement, reversals, ledger inconsistencies, illegal transitions, broken relationships). Integer minor-unit arithmetic only; tolerances are configurable integers.
- **Incident cohorts.** Problem payments with the same failure signature are tested attribute by attribute against all payments (two-proportion z-test plus lift). Causes are ranked hypotheses with supporting and contradicting evidence, never conclusions; a person confirms or rejects them.
- **Exposure.** Per currency, never summed across currencies, each payment counted once; potential duplicates kept apart.
- **Evidence graph.** Every edge is `verified` (shared identifier), `inferred` (derived), `suggested` (a hypothesis) or `unresolved` (expected, not found), with its reason and evidence ids.
- **Operational context.** Linked Jira issues, their pull requests, commits, builds and deployments from Teamwork Graph (read only), and Confluence runbooks; each source reports its own state.
- **Import.** CSV, JSON and JSONL through a mapping wizard with row-level validation, plus HMAC-signed webhooks with replay protection. Imports are idempotent.
- **Reports.** Six types; every statement is tagged fact, calculation or interpretation with source ids. Markdown and formula-safe CSV export.
- **Rovo agent.** *PayoutLine Investigator* with 14 actions; read-only tools are also exposed through `rovo:mcp`.

## Run it locally

Requires [Bun](https://bun.sh) 1.3+.

```bash
bun install && (cd static/app && bun install)
bun run build                      # builds the UI into static/app/dist
bun scripts/dev-server.ts --seed   # http://127.0.0.1:4317 with the synthetic demo
```

The harness runs the same handlers Forge runs, in-process, against SQLite using the production SQL. Atlassian integrations answer `not_configured` locally; nothing is faked. `PAYOUTLINE_ROLE=viewer` runs as a viewer.

## Verify

```bash
bun run verify          # typecheck, lint (Biome + money + boundary checks), tests, UI build, docs check
bun scripts/check-manifest.ts   # manifest against the published @forge/manifest schema
bun scripts/smoke.ts            # every UI operation against a running harness
```

## Deploy to a Jira site

Needs an Atlassian account and the Forge CLI (Node 22.23+ or 24.22+):

```bash
npx @forge/cli login
npx @forge/cli register        # writes your app id into manifest.yml
bun run build
npx @forge/cli lint
npx @forge/cli deploy
npx @forge/cli install --site <your-site>.atlassian.net --product jira
```

Rovo agents need Rovo on the site; external MCP access is enabled by a site admin under Connected apps. See [docs/guides/DEPLOY.md](docs/guides/DEPLOY.md).

## Documentation

- [Product strategy](docs/PRODUCT_STRATEGY.md) · [Competitive landscape](docs/COMPETITIVE_LANDSCAPE.md)
- [Architecture](docs/ARCHITECTURE.md) · [Data model](docs/DATA_MODEL.md) · [Security](docs/SECURITY.md)
- Guides: [Demo script](docs/guides/DEMO_SCRIPT.md) · [Importing data](docs/guides/IMPORTING.md) · [Deploying](docs/guides/DEPLOY.md) · [Verification checklist](docs/guides/VERIFICATION.md)
- [Forge platform research notes](docs/research-notes-forge.md)

## Demo data

The synthetic dataset (360 payments on 2026-12-17, scenarios A–G) is labelled demo everywhere, runs on a pinned analysis clock, uses invented providers and `DEMO-` issue keys, and is removed in Settings without touching real data.
