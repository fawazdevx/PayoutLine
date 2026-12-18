# Forge platform facts PayoutLine depends on

Verified 2026-12-18 from the published packages (@forge/manifest 13.11.0 schema, @forge/api 8.6.1 types) and developer.atlassian.com pages. Re-verify before relying on anything marked unverified.

## Teamwork Graph (Preview)
- Backend: `api.asUser().requestTeamworkGraph(query, variables, operationName, extensions, headers)`. asUser only, so it cannot run in a web trigger (no user context). Frontend equivalent in @forge/bridge.
- GraphQL against `/gateway/api/graphql/twg`. Raw `cypherQuery` is unavailable to new apps; use curated queries or persisted Cypher (`customQuery(queryKey, ...)`).
- Curated Jira fields: `jiraWorkItemDevelopmentArtifacts` (PRs, commits, branches, builds, deployments, designs, repositories), `jiraWorkItemLinkedExternalPullRequests`, `jiraWorkItemLinkedExternalDeployments`. `id` is an ARI (`ari:cloud:jira:<cloudId>:issue/<issueId>`), `first` max 25.
- Missing scope = empty result, not an error. PayoutLine therefore reports "no artifacts returned (scope may be missing)" rather than "none exist".
- Scopes: `read:graph:issue:jira`, `read:graph:pull-request:external`, `read:graph:commit:external`, `read:graph:build:external`, `read:graph:deployment:external`, `read:graph:branch:external`, `read:graph:repository:external`. `read:graph:jira`/`read:graph:confluence` are being retired.
- Unverified: exact fields on `ExternalCommit`, `ExternalBuild`, `ExternalDeployment` — PayoutLine queries only `__typename`, `id` and fields confirmed on the PR type, and reads the rest defensively.

## rovo:mcp (Preview)
- `{ key, name (<=30), tools: [action keys] (<=50) }`, one per app. From 2027-01-05 apps with `rovo:mcp` also need `app.rovo` metadata.
- External exposure off by default; a site admin enables it under Administration → Apps → Sites → Connected apps → the app → tools.
- Endpoint `https://mcp.atlassian.com/forge/<appId-uuid>`, OAuth 2.1, tools run with the user's permissions.
- Known issue: `asUser()` from external clients fails until the user has an app consent entry. PayoutLine's MCP tools read only PayoutLine's own SQL store (no asUser needed), so they work regardless.

## Rovo actions
- Handler `(payload, context)`; inputs arrive as top-level payload fields; `payload.context` has `cloudId`, `moduleKey`, and Jira `issueKey`/`issueId`/`projectKey` when invoked in Jira. `context.accountId` identifies the user. Inputs are LLM-written: never used for authorization.
- Return a string or JSON. 55 s timeout.

## Forge SQL
- One database per installation (tenant isolation by the platform). Prod 1 GiB, 200 tables, 6 MiB/row, 1 MiB request / 4 MiB response per query, SELECT 5 s, DML 10 s, DDL 20 s, 150 DML/s, 25 DDL/min.
- `migrationRunner.enqueue(name, ddl).run()`; run idempotent DDL from a trigger/async consumer and before first use.

## Web triggers
- Event has raw `body` string and `headers` (name → string[]), so HMAC verification is possible. Return `{statusCode, headers, body}`.
- Public URL, no auth by Forge, no user context. 55 s, 5 MB payload.
