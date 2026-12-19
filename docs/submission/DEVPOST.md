# Devpost submission draft — PayoutLine

Paste each section into the matching field. Fields marked TODO need something only you have.

---

## Project overview

**Project name:** PayoutLine

**Elevator pitch** (200 characters max):

> Finds which payouts broke, how much money is stuck in each currency, and what they have in common, then traces it to the Jira issue and deploy behind it. Built on Forge, with a Rovo agent.

---

## Project details

### About the project

```markdown
## Inspiration

When payouts to one corridor start piling up as "pending", everyone gets asked the same questions at once. Which payments? How much money, in which currencies? Since when? What do they have in common? Did a deploy cause it? Who owns the fix?

The answers exist, but they are split across a provider dashboard, a ledger export, a deploy log and a Jira board. On-call ends up joining CSVs in a spreadsheet while finance waits for a number. I wanted that evidence in one place, inside the tool where the incident is already being managed.

## What it does

PayoutLine runs inside Jira. You import payment events (CSV, JSON, JSONL, or signed webhooks), and it:

- **Rebuilds every payment** from the events your systems actually sent, even when they arrive out of order, duplicated or with gaps. Each payment shows what is missing, late or contradictory, alongside what succeeded.
- **Reconciles with 14 deterministic rules:** missing legs, duplicate settlements, amount, FX and fee mismatches, stuck states, partial settlements, reversals and ledger inconsistencies. All money is integer minor units. No floats anywhere.
- **Groups failures into incidents with statistics you can explain.** For example: "87 payments share processor version 2.14.0 (z = 19.0), while 18 payments on 2.13.4 completed in the same window." Causes are ranked hypotheses with supporting and contradicting evidence. A person confirms or rejects them; the app never claims a root cause is proven.
- **Reports exposure per currency** and never adds naira to cedis.
- **Draws an evidence graph** where every link is marked verified, inferred, suggested or unresolved, with the records that justify it.
- **Pulls in engineering context:** linked Jira issues, plus pull requests, commits, builds and deployments from Teamwork Graph, and Confluence runbooks.
- **Writes defensible reports.** Every statement is tagged as a fact, a calculation or an interpretation, with its sources.

A Rovo agent, **PayoutLine Investigator**, can do the same investigation in conversation through 14 actions. The read-only actions are also exposed as an MCP server. The agent reads PayoutLine's records and says "unknown" when the data doesn't support an answer.

## How I built it

- **Forge** functions on the Node 22 runtime, **Forge SQL** for payments, events and findings, and **Forge storage** for secrets.
- A React UI in a Custom UI global page, plus a Jira issue panel that shows the payment evidence linked to an issue.
- The **transaction spine** links events across references (provider ref, end-to-end ref, transaction hash) with union-find, and keeps every event's source and raw-record hash.
- **Cohorts** use a two-proportion z-test plus lift, attribute by attribute, instead of a model. That makes them reproducible and easy to explain on one slide.
- **Teamwork Graph** is used read-only. Financial data never goes into a shared graph.
- Jira writes (creating an incident issue) need a human to approve a draft first, and every write is audited.
- Roles: everyone starts as a viewer, and admins grant analyst or admin from a People and roles screen.
- 113 automated tests, a check that bans floating-point money in the codebase, and a local harness that runs the same handlers against SQLite.

## Challenges I ran into

- **Money and JSON.** `JSON.parse` turns `100000000000000001` into a float and loses cents. I parse JSON losslessly so amounts keep their exact source text.
- **Not overclaiming.** It is easy to make an incident tool sound certain. I had to design the data model so a cause stays a hypothesis until a person signs off, and so a link the app inferred never looks like one it verified.
- **Webhook retries.** A webhook that fails halfway must be retryable without double-counting. Deliveries are claimed, then released if processing fails.
- **Forge details:** 23-character function key limits, Developer Spaces, and getting the bundler to emit with a strict TypeScript setup.

## Accomplishments that I'm proud of

- Every number on screen can be traced back to the source records behind it.
- The demo covers seven realistic failure scenarios, including a bad processor release, duplicate settlements, a partial stablecoin settlement and a ledger mismatch. All of it is clearly labelled as demo data and removable in one click.
- An independent code audit found 15 issues before submission. I fixed 14, each with a regression test.

## What I learned

Context is what turns a pile of failed payments into a decision. The statistics say *what* the failures have in common, and Teamwork Graph and Jira say *what changed and who owns it*. Neither half is enough alone.

## What's next for PayoutLine

- Direct provider API connectors behind the same import layer.
- Scheduled reconciliation runs, with Jira automation alerts when a new cohort crosses a severity threshold.
- Export an incident timeline to Confluence as a post-incident review draft.
- A Marketplace listing.
```

### Built with (tags)

```
atlassian-forge, forge-sql, rovo, rovo-agent, mcp, teamwork-graph, jira, confluence, typescript, react, vite, node.js, bun, sqlite, biome
```

### "Try it out" links

- TODO: GitHub repo URL, if you make it public.
- TODO: the installation link (see below).

### Image gallery

TODO: screenshots at a 3:2 ratio. I'd use Command Center, an incident with its cohort statistics, the evidence graph, and a payment's lifecycle.

### Demo video URL

TODO: public YouTube link, under 5 minutes. Script: `docs/guides/DEMO_SCRIPT.md`.

---

## Additional info (for judges)

**What date did you start this project?** 2026-12-18

**Is your project new, or did it exist before October 27, 2026?** New

**Installation link:** TODO. In the developer console, open PayoutLine › Distribution › Edit, turn on sharing (production environment), and paste the link here:
https://developer.atlassian.com/console/myapps/9cc42df5-7b3d-4aad-a1dd-e0b7ff23b3d4/manage/distribution

**Testing instructions:**

```
1. Install PayoutLine from the installation link onto a Jira Cloud site, and accept the requested scopes. For the Confluence runbook search, install it for Confluence on the same site too.
2. In Jira, open Apps > PayoutLine.
3. On the empty Command Center, click "Load the synthetic demo dataset" (or Settings > "Reset and reseed demo"). This loads 360 synthetic payments with seven failure scenarios. Everything is labelled DEMO, and "Remove demo data" deletes it without touching anything else.
4. Command Center: open exposure per currency and the active incidents.
5. Incidents: open the processor-release incident to see the cohort statistics, the ranked hypotheses with supporting and contradicting evidence, and Confirm / Reject.
6. Payments: search any payment id and open its lifecycle. Missing and late events are shown.
7. Reconciliation: findings from 14 rules, filterable by rule and severity.
8. Evidence graph: the links are coloured verified, inferred, suggested or unresolved.
9. Reports: generate an incident report. Every line is tagged fact, calculation or interpretation.
10. Rovo (requires Rovo on the site): open Rovo chat, choose "PayoutLine Investigator", and ask "Which payments are stuck right now and why?"
11. Import: pick a type, click "Use sample rows" or upload a CSV, then map columns and import. Settings can also generate a webhook secret for signed webhook ingestion.

You are an admin as the site's Jira administrator. Other users start as viewers. Grant roles in Settings > People and roles.
No credentials are needed. The app moves no money and calls no external payment systems.
```

**App ID:** `9cc42df5-7b3d-4aad-a1dd-e0b7ff23b3d4`

**Explain how your project meets the main technology requirement:**

```
PayoutLine is a Forge app on the Node 22 runtime. It uses:
- Jira: a global page (the main app) and an issue panel, Jira REST as the signed-in user for linked issues, user search for roles, and creating incident issues after human approval.
- Rovo: a rovo:agent ("PayoutLine Investigator") with 14 actions, and a rovo:mcp server exposing the read-only tools to MCP clients.
- Teamwork Graph: reads pull requests, commits, builds, deployments and branches linked to an incident's Jira issues (read-only scopes).
- Confluence: searches runbooks relevant to an incident.
- Forge platform: Forge SQL with migrations, Forge storage for secrets, a web trigger for HMAC-signed webhook ingestion, and Custom UI.
```

**Category:** Apps for Specialized Industries

**Why this track:**

```
PayoutLine is built for one industry's experts: payment operations, finance and reconciliation teams at companies that move money. Its core logic is specific to payments: exact minor-unit money, multi-currency exposure, FX and fee reconciliation, settlement and reversal lifecycles, and stablecoin legs. It turns that specialist knowledge into something the incident team can act on inside Jira.
```

**Bonus prize:** Best Agents (Rovo). If the form allows more than one, add Best app with Atlassian MCP and Best apps with Teamwork Graph integration.

**Marketplace URL:** leave blank.

**Experience building with Forge:**

```
What worked well: Forge SQL made a real relational model possible inside the platform, which a reconciliation engine needs. Rovo actions on the same functions as the UI meant the agent and the screens share one source of truth. The manifest linter caught real problems before deploy.

What I struggled with: the CLI binary is named "forge", which clashes with Foundry's forge on a developer machine. A first register needs a Developer Space, which isn't obvious. The 23-character function key limit only shows up at lint time. The default bundler setup failed with a strict TypeScript config that has noEmit set. And a development install on a real site needs a separate production deploy before you can share it.

What I'd improve: a schema in the local package for new manifest fields before they become warnings (the app.rovo field), and clearer docs on running a local harness against Forge SQL semantics.
```

**AI tools used:**

```
Claude Code (Anthropic) for implementation, test writing and an independent code audit. All money logic, statistics and security rules are covered by tests that I reviewed.
```

TODO: confirm this is accurate for you, and add any other tools you used.

**How much did this hackathon help you develop new skills?** / **How likely are you to use Forge again?** These are your answers to give.
