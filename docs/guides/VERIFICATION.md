# Verification checklist

Automated (run before every deploy):

- [ ] `bun run verify` — typecheck (backend and UI), Biome, money check, boundary check, all tests, UI build, docs check
- [ ] `bun scripts/check-manifest.ts` — manifest valid against @forge/manifest; every handler, action and MCP tool resolves; MCP tools are GET only
- [ ] `bun scripts/dev-server.ts --seed` then `bun scripts/smoke.ts` — every UI operation answers
- [ ] `forge lint` — needs an Atlassian login

On a real site (manual until automated browser checks run there):

- [ ] Global page renders Command Center at 1440, 1024 and 768 px with no console errors
- [ ] Payment detail, incident detail, graph, import wizard, reports and settings render and act
- [ ] Linking a real Jira issue shows its summary; Teamwork Graph panel shows artifacts or an explicit state
- [ ] Draft → confirm creates exactly one Jira issue with the payoutline label, and the audit trail records it
- [ ] Rovo Investigator answers a stuck-payment question citing payment ids and states the data is demo data
- [ ] Webhook with a valid signature returns 202; replay returns duplicate_delivery; tampered body returns 401
