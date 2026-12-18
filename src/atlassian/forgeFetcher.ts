import api, { assumeTrustedRoute } from "@forge/api";
import type { AtlassianFetcher } from "./forge";

/**
 * Forge-backed fetcher. All calls run asUser so Jira, Confluence and Teamwork
 * Graph permissions of the person using PayoutLine apply.
 *
 * Paths are built only by ForgeAtlassianClient from validated inputs (issue
 * keys checked against JIRA_KEY_RE, query strings encodeURIComponent-ed), which
 * is why assumeTrustedRoute is safe here.
 */
export function forgeFetcher(cloudId: string | undefined): AtlassianFetcher {
  return {
    async jira(path, init) {
      const res = await api.asUser().requestJira(assumeTrustedRoute(path), {
        method: init?.method ?? "GET",
        headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) },
        body: init?.body ? JSON.stringify(init.body) : undefined,
      });
      return { status: res.status, json: () => res.json() };
    },
    async confluence(path) {
      const res = await api.asUser().requestConfluence(assumeTrustedRoute(path), { headers: { Accept: "application/json" } });
      return { status: res.status, json: () => res.json() };
    },
    async teamworkGraph(query, variables) {
      const res = await api.asUser().requestTeamworkGraph(query, variables);
      return { status: res.status, json: () => res.json() };
    },
    cloudId: () => cloudId,
  };
}
