# Demo script (about 4 minutes)

The demo dataset is synthetic and labelled everywhere. Load it from Command Center on an empty workspace, or Settings › Reset and reseed demo.

1. **Command Center.** Note the demo banner and pinned clock (17 Dec 2026, 16:00 UTC). 87 payments stuck. Exposure is shown per currency, never summed. Two incidents, one critical.
2. **Open the critical incident.** "87 payments stuck at payout instruction". Shared attributes: webhook processor `provider-a-webhooks@2.14.0` in 87/87 of the cohort and 87/360 of the baseline, z ≈ 19. Corridor varies (US-NG and US-GH), which points away from a corridor problem.
3. **Hypotheses.** The 2.14.0 deployment leads (strong): timing, version split, and 18 Provider A payments on 2.13.4 that completed normally. The payout-orchestrator 7.4.0 deploy is weak: no affected payment ran on it. Nothing is "confirmed"; confirming needs an evidence note.
4. **Graph tab.** The incident → deployment edge is dashed amber: *suggested*. Deployment → PR #1287 and commit are *inferred* (same service and version). Click an edge to read its reason.
5. **Operational context.** DEMO-412 is flagged as a synthetic key. On a real site this panel shows the linked issue's PRs, builds and deployments from Teamwork Graph, or says exactly why it can't.
6. **Payment PMT-1217-A001** (scenario A): stablecoin settled, payout reported, no recipient evidence → *unverified*, not completed. Graph shows the missing stages as unresolved.
7. **PMT-1217-B001** (scenario B): duplicate settlement on-chain, critical; the re-delivered webhook is a duplicate event, not money.
8. **Reconciliation.** Re-run; same findings, same ids (deterministic). Open the FX discrepancy on PMT-1217-C001: expected, observed, difference, procedure.
9. **Reports.** Generate the incident report: every line tagged FACT, CALC or INTERPRETATION with source ids. Export CSV.
10. **Rovo.** Ask the Investigator "Is the current incident caused by a deployment?" It answers with the leading hypothesis, its strength and contradictions, and offers to draft a Jira issue, creating it only after you approve the draft.
