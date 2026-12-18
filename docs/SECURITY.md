# Security

## Threat model in one paragraph

PayoutLine holds payment records, customer references and ledger data for one Atlassian site. The risks that matter: another tenant or an unauthorized user reading that data; a forged or replayed webhook injecting events; imported text steering the Rovo agent into a write the user did not intend; an export that executes in a spreadsheet; and an AI answer that invents a record or presents a guess as a fact. PayoutLine cannot move money, so it cannot be used to move money.

## Controls

| Risk | Control | Where | Proof |
|---|---|---|---|
| Cross-tenant reads | Forge per-installation SQL database, plus `workspace_id` leading every key and query; workspace from the platform's site id, never from a payload | `src/forge/context.ts`, `src/storage/*` | `tests/repository.test.ts` (ISC-37), `tests/security.test.ts` (payload workspace ignored) |
| Unauthorized writes | Roles viewer < analyst < admin. Everyone defaults to viewer (read-only); Jira administrators are always admins and cannot be demoted; admins grant analyst or admin to named people in Settings › People and roles (Jira user search), never admin as the default; nobody changes their own role; every grant and revoke is audited with before and after; every write calls `requireRole` | `src/services/context.ts`, `src/services/settings.ts` | `tests/roles.test.ts`, `tests/security.test.ts` › authorization |
| Untrusted input | zod schemas on every operation; file size (5 MB) and row (20,000) limits; binary rejected; per-field validation; LIKE wildcards escaped | `src/api/handlers.ts`, `src/ingestion/*`, `src/storage/sql.ts` | `tests/ingestion.test.ts`, `tests/repository.test.ts` |
| Forged or replayed webhooks | HMAC-SHA256 over `timestamp.body`, constant-time compare, ±5 minute window, delivery-id replay table, 1 MB body cap, idempotent event ids | `src/security/webhook.ts`, `src/services/webhooks.ts` | `tests/security.test.ts` › webhooks |
| Webhook secret exposure | Generated server-side, stored in the Forge secret store (KVS `setSecret`), shown once, rotation audited | `src/services/settings.ts`, `src/forge/context.ts` | — |
| Prompt injection via imported text | Free text returned to the agent as `untrustedText` with an instruction-like flag; the agent prompt forbids following it; reads never change state | `src/security/untrusted.ts`, `src/agent/prompt.md` | `tests/security.test.ts` › injected instructions |
| Unintended external writes | The only one (create Jira issue) needs `confirmed=true` after the exact draft was shown; Rovo also confirms non-GET actions; MCP exposes GET actions only | `src/services/atlassian.ts`, `manifest.yml` | `tests/security.test.ts`, `scripts/check-manifest.ts` |
| CSV formula injection | Cells starting with `= + - @` tab or CR are prefixed with `'` (plain negative numbers excepted); every cell quoted | `src/security/csv.ts` | `tests/security.test.ts` › CSV |
| Personal data | Customer ids pseudonymized at import (keyed hash per workspace); wallet addresses masked in lists and agent output; raw payloads visible to admins only | `src/ingestion/normalize.ts`, `src/security/masking.ts`, `src/services/queries.ts` | — |
| Fabricated integrations | Every Atlassian call returns its real state (`ok`, `empty`, `unauthorized`, `unavailable`, `not_configured`, `error`); demo Jira keys are `DEMO-` and flagged as not existing | `src/atlassian/*` | `tests/atlassian.test.ts` |
| Teamwork Graph leakage | Read-only; no connector SDK, no `graph:connector` module | `scripts/check-boundaries.ts` | boundary check in `bun run lint` |
| Audit | Every write appends an audit event (actor, action, target, detail) | `src/services/*` | visible in Command Center › Recent activity |
| Error leakage | Unexpected errors are logged server-side; clients get a generic message | `src/api/handlers.ts`, `src/actions/index.ts` | — |

## Permissions requested

`read:jira-work`, `write:jira-work` (create issues on confirmation), `read:jira-user`, `storage:app`, `search:confluence`, `read:confluence-content.summary`, and the read-only Teamwork Graph scopes for issues, pull requests, commits, builds, deployments, branches and repositories. No egress to external domains.

## Not yet done

- Data retention: `retentionDays` is stored and shown but no scheduled purge runs yet.
- A self-serve "view raw payload with PII masked" for analysts; today raw payloads are admin-only.
- Penetration testing on a live site.
