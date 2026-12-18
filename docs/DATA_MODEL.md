# Data model

Every table's primary key starts with `workspace_id`. Large or nested values live in a JSON `doc` column; columns that queries filter or sort on are real columns with indexes. Schema is defined once in `src/storage/schema.ts` and rendered per dialect; migrations are named `v001_create_<table>` / `v001_index_<index>` and applied by Forge's `migrationRunner` (install, upgrade, and lazily before first use).

## Facts (append-only)

| Table | Holds | Notes |
|---|---|---|
| `data_sources` | Where data comes from (file import, webhook, synthetic) | `demo` flag |
| `import_jobs` | One row per import: counts, row errors, the mapping used, who ran it | mapping kept so raw rows can be reprocessed |
| `raw_events` | Every received record verbatim, its sha256, parsed fields, accepted or not | never modified |
| `canonical_events` | Normalized events: refs, stage, status, money, occurred and ingested time, provenance, integrity hashes | id = hash(workspace, source, source event id); replaced only by a higher normalization version |
| `ledger_entries` | Imported ledger lines | money as `{amount: minor-unit string, currency}` |
| `engineering_changes` | Deployments, PRs, commits, builds | `origin`: demo, import or teamwork_graph |
| `webhook_deliveries` | Delivery ids seen | replay protection |

## Derived (rebuilt by the pipeline)

| Table | Holds |
|---|---|
| `payments` | Reconstructed payment (summary columns + full spine in `doc`), `amount_minor` as DECIMAL, `search_text` for reference search |
| `reconciliation_runs` | Each run's configuration, input digest, counts |
| `reconciliation_findings` | Findings with expected, observed, difference, source record ids, procedure; `status` preserved across reruns |
| `incidents`, `incident_payments` | Cohorts with statistics, exposure, hypotheses; membership table for "payments in incident" queries |

## Human and platform state

| Table | Holds |
|---|---|
| `decisions` | Incident status and hypothesis confirm/reject decisions, with who, when and the evidence note. Kept apart from derived data so rebuilds never lose them. |
| `atlassian_links` | Payment or incident ↔ Jira issue, created by a person |
| `audit_events` | Every write: actor, action, target, detail |
| `workspace_settings` | Tolerances, fee schedules, disabled rules, roles, masking, retention |
| `investigation_reports` | Generated reports with tagged statements |
| `workspace_meta` | Analysis clock (demo), last rebuild summary |

## Money

Amounts are integers in the currency's minor unit (ISO 4217 exponent; tokens by their decimals, e.g. USDC 6, ETH 18), carried as strings in JSON and `bigint` in code. FX rates are exact rationals parsed from decimal strings; conversion rounds half-even and reports the residue. Tolerances are integer basis points or integer minor units. Totals are per currency (`MoneyBag`); nothing sums across currencies. `scripts/check-money.ts` fails the build on float arithmetic in money paths.
