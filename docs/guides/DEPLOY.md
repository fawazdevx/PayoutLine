# Deploying to a Jira site

1. Install the Forge CLI (needs Node 22.23+ or 24.22+): `npm i -g @forge/cli`, then `forge login` with an Atlassian API token.
2. `forge register` in the repo root. It replaces the placeholder `app.id` in `manifest.yml`.
3. `bun install && (cd static/app && bun install) && bun run build`.
4. `forge lint` — fix anything it reports (the offline `scripts/check-manifest.ts` covers the published schema, not every platform rule).
5. `forge deploy` (development environment first), then `forge install --site <site>.atlassian.net --product jira`.
6. Open Jira › Apps › PayoutLine. As a Jira admin you are a PayoutLine admin; load the demo or import data. Everyone else starts as a viewer: grant analyst to the people who investigate under Settings › People and roles.
7. Settings › Webhook signing secret › Generate, if providers will push events. `forge webtrigger` prints the URL.
8. Rovo: the Investigator appears in Rovo chat on sites with Rovo. MCP: a site admin enables PayoutLine's tools under Administration › Apps › Connected apps; the endpoint is `https://mcp.atlassian.com/forge/<app-id>`.

Production deploys use `forge deploy -e production` after the same checks.
