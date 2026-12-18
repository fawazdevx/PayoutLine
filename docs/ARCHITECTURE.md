# Architecture

PayoutLine is one Forge app with a pure TypeScript engine at its centre. Everything platform-specific sits at the edges, so the engine runs the same in Forge, in tests and in the local harness.

```
             Jira global page / issue panel (Custom UI, React)       Rovo agent / MCP client
                         │ @forge/bridge invoke                            │ action (payload, context)
                         ▼                                                 ▼
   src/index.ts ── resolver ──► src/api/handlers.ts (zod) ─┐     src/actions (bounded, untrusted text fenced)
   src/index.ts ── webtrigger ─► src/services/webhooks.ts ─┤                │
                                                           ▼                ▼
                                      src/services/*  (use cases, roles, audit)
                                           │                    │
                         ┌─────────────────┴─────┐       src/atlassian (Jira, Confluence, Teamwork Graph; asUser)
                         ▼                       ▼
              src/engine (pure)          src/storage (Repository)
   spine · reconciliation · incidents     SqlRepository ── forgeSql (MySQL dialect, Forge SQL)
   exposure · graph                                  └──── sqlite   (tests, local harness)
              ▲                           MemoryRepository (tests)
        src/domain (money, ids, time, types)
```

## Layers

| Layer | Path | Rule |
|---|---|---|
| Domain | `src/domain` | Money (bigint minor units, exact rational FX), deterministic ids, timestamps, types. No I/O. |
| Engine | `src/engine` | Pure functions over domain types: spine reconstruction, 14 reconciliation rules, cohort detection and hypotheses, exposure, evidence graph. No `@forge`, storage or services imports (enforced by `scripts/check-boundaries.ts`). |
| Ingestion | `src/ingestion` | Parse (CSV RFC 4180, JSON, JSONL; size and row limits), map (synonym suggestions, reviewed by a person), normalize (per-field validation, pseudonymization, canonical hashing). |
| Storage | `src/storage` | One `Repository` contract. `SqlRepository` runs the same SQL on Forge SQL (MySQL) and SQLite; schema is data in `schema.ts`; migrations are generated per dialect. `MemoryRepository` for unit tests. |
| Services | `src/services` | Use cases: ingestion, the analysis pipeline, queries, incident decisions, Atlassian actions, reports, settings, demo seed, webhooks. Every write checks the caller's role and is audited. |
| API | `src/api/handlers.ts` | One table of operations with zod schemas; errors mapped to typed codes; identity and workspace always from the platform context. |
| Actions | `src/actions` | Rovo actions: compact output, demo notices, untrusted text fenced; Jira creation requires `confirmed=true`. |
| Forge adapters | `src/index.ts`, `src/forge`, `src/atlassian/forge*.ts`, `src/storage/forgeSql.ts` | The only code that imports `@forge/*`. |
| UI | `static/app` | React + Cytoscape Custom UI. Calls the bridge in Jira and the harness on localhost. Response types are imported from the services (type-only). |

## The analysis pipeline

Raw and canonical events are append-only facts; everything else is derived and rebuilt.

1. **Import** stores every raw row verbatim (accepted or rejected) and the canonical events whose deterministic id is new.
2. **Rebuild** (`src/services/pipeline.ts`): reconstruct all payments as of the analysis clock → replace the payment set → run reconciliation (finding ids are deterministic, so a person's acknowledged/resolved status survives) → detect incidents → re-apply human decisions stored separately → replace incidents.
3. The analysis clock is "now" for real data. A seeded demo pins its own clock so its scenarios stay reproducible, and the UI says so.

Rebuild runs synchronously in the invoking function. That is sized for thousands of payments inside the 25-second resolver limit; the step to larger workspaces is an async event consumer with checkpointing (noted in code).

## Determinism

Same inputs, same outputs: event grouping uses union-find with a lexical tiebreak; ids are hashes of their inputs; findings and incidents carry a digest of their inputs. The spine test shuffles input order 50 times and requires identical output.

## Atlassian integration

- Jira REST and Confluence search run `asUser`, so the user's own permissions apply.
- Teamwork Graph is queried read-only with the curated `jiraWorkItemDevelopmentArtifacts` query (falls back to the minimal verified fields on a schema error). An empty result is reported as "empty, scope may be missing", never as "nothing exists".
- No financial data is written to Teamwork Graph; the connector SDK is not a dependency (checked by `check-boundaries.ts`).
- Web triggers have no user, so they never call Atlassian APIs.

## Tenancy

Forge gives each installation its own SQL database. PayoutLine additionally scopes every key and query by `workspace_id`, derived from the site id in the platform context (identically for resolvers, actions and the web trigger). The repository contract tests prove a second workspace in the same database sees nothing of the first.
