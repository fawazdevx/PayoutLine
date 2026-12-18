# Product strategy

## The problem

A payout company's worst hour looks like this: payments to one corridor start piling up "pending", the provider's status page is green, finance cannot tell how much money is in limbo, support is fielding tickets, and engineering shipped three things this morning. The evidence exists, split across provider webhooks, the ledger, the deploy log and Jira, and nobody can see it together. The questions are always the same: which payments, how much money in which currencies, since when, what do they have in common, what changed, who owns it, and what do we tell people.

## Who it is for

- **Payment operations** investigating individual payments and stuck queues.
- **Finance and reconciliation** answering "how much is exposed, and is the ledger right?"
- **Engineering on-call** deciding whether a deploy caused it, with evidence rather than a hunch.
- **Incident leads** who need a report every statement of which can be defended.

They already live in Jira. PayoutLine puts the financial evidence where the incident is managed.

## What makes it different

1. **Reconstruction, not a dashboard.** The transaction spine is built from what systems emitted, so it shows what is missing, duplicated, late or contradictory, not only what succeeded.
2. **Deterministic money.** Integer arithmetic, exact FX, per-currency totals, reproducible runs with input digests. An auditor can rerun it.
3. **Explainable cohorts.** "These 87 payments share processor version 2.14.0 (z = 19.0); 18 payments on 2.13.4 completed in the same window." Hypotheses carry their contradictions and what would confirm them.
4. **Honest AI.** The Rovo agent reads PayoutLine's records and says when something is unknown. It never confirms a root cause, never sums currencies, never writes without approval.
5. **Inside Atlassian.** Jira issues, Teamwork Graph development context and Confluence runbooks, with each source's real availability shown.

## Scope decisions

- **No money movement, ever.** It removes a whole class of risk and keeps the product an evidence tool.
- **Files and signed webhooks first.** Every provider can export a CSV; direct provider API connectors come after the core is trusted.
- **Statistics over machine learning for cohorts.** Explainable on a slide, reproducible, and right for the data volumes of one company's daily payouts.
- **Teamwork Graph read-only.** Financial data does not belong in a shared graph.

## What comes next

1. Async pipeline with checkpointing for workspaces past tens of thousands of payments.
2. Scheduled retention purge and scheduled reconciliation runs.
3. Provider connectors (pull from provider APIs) behind the same normalization layer.
4. Incident timeline export to Confluence as a post-incident review draft (with confirmation).
5. Alerting through Jira automation when a new cohort crosses a severity threshold.
