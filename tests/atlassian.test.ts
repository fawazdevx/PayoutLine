import { describe, expect, test } from "bun:test";
import { type AtlassianFetcher, ForgeAtlassianClient } from "../src/atlassian/forge";
import { generateDemo } from "../src/demo/generate";
import { incidentGraph, paymentGraph } from "../src/engine/graph";
import { seedDemo } from "../src/services/demo";
import { makeCtx } from "./ctx";

const res = (status: number, body: unknown) => ({ status, json: async () => body });

function fetcher(over: Partial<AtlassianFetcher>): AtlassianFetcher {
  return {
    jira: async () => res(404, {}),
    confluence: async () => res(404, {}),
    teamworkGraph: async () => res(200, { data: { jiraWorkItemDevelopmentArtifacts: { edges: [] } } }),
    cloudId: () => "11111111-2222-3333-4444-555555555555",
    ...over,
  };
}

describe("Atlassian client states", () => {
  test("403 is unauthorized, 429 is unavailable, and neither returns data", async () => {
    const c403 = new ForgeAtlassianClient(fetcher({ jira: async () => res(403, {}) }));
    expect((await c403.getIssue("OPS-1")).status).toBe("unauthorized");
    const c429 = new ForgeAtlassianClient(fetcher({ jira: async () => res(429, {}) }));
    expect((await c429.listProjects()).status).toBe("unavailable");
  });

  test("an empty Teamwork Graph result is reported as empty with the scope caveat, not as 'no artifacts exist'", async () => {
    const c = new ForgeAtlassianClient(fetcher({ jira: async () => res(200, { id: "10001", key: "OPS-1", fields: {} }) }));
    const r = await c.devArtifacts("OPS-1");
    expect(r.status).toBe("empty");
    if (r.status !== "ok") expect(r.reason).toMatch(/scope/i);
  });

  test("a schema error falls back to the minimal query; a scope error maps to unauthorized", async () => {
    let calls = 0;
    const c = new ForgeAtlassianClient(
      fetcher({
        jira: async () => res(200, { id: "10001", key: "OPS-1", fields: {} }),
        teamworkGraph: async () => {
          calls++;
          return calls === 1
            ? res(200, { errors: [{ message: "Cannot query field 'url' on type ExternalCommit", extensions: { classification: "ValidationError" } }] })
            : res(200, { data: { jiraWorkItemDevelopmentArtifacts: { edges: [{ node: { __typename: "ExternalPullRequest", id: "pr-1", title: "Fix" } }] } } });
        },
      }),
    );
    const r = await c.devArtifacts("OPS-1");
    expect(calls).toBe(2);
    expect(r.status).toBe("ok");
    if (r.status === "ok") expect(r.data[0]).toMatchObject({ type: "pull_request", title: "Fix" });
    const denied = new ForgeAtlassianClient(
      fetcher({ jira: async () => res(200, { id: "1", key: "OPS-1", fields: {} }), teamworkGraph: async () => res(200, { errors: [{ message: "Missing scope read:graph:issue:jira" }] }) }),
    );
    expect((await denied.devArtifacts("OPS-1")).status).toBe("unauthorized");
  });

  test("invalid issue keys are refused before any request", async () => {
    let called = false;
    const c = new ForgeAtlassianClient(
      fetcher({
        jira: async () => {
          called = true;
          return res(200, {});
        },
      }),
    );
    expect((await c.getIssue("ops-1/../../admin")).status).toBe("error");
    expect(called).toBe(false);
  });
});

describe("evidence graph", () => {
  test("payment graph: identifier links are verified, missing stages unresolved; incident→deploy only suggested", async () => {
    const ctx = makeCtx();
    await seedDemo(ctx, { skipRoleCheck: true });
    const input = {
      payments: await ctx.repo.listAllPayments(ctx.workspaceId),
      findings: (await ctx.repo.queryFindings(ctx.workspaceId, { limit: 500 })).items,
      ledger: await ctx.repo.listLedgerEntries(ctx.workspaceId),
      changes: await ctx.repo.listChanges(ctx.workspaceId),
      incidents: await ctx.repo.listIncidents(ctx.workspaceId),
      links: [],
    };
    const a = paymentGraph("PMT-1217-A001", input);
    expect(a.edges.some((e) => e.status === "unresolved" && e.target.includes("recipient_credit"))).toBe(true);
    expect(a.edges.filter((e) => e.relation === "evidenced_by").every((e) => e.status === "verified" && e.evidence.length > 0)).toBe(true);
    const stuck = generateDemo().cohortE[0] ?? "";
    const inc = input.incidents.find((i) => i.paymentIds.includes(stuck));
    const g = incidentGraph(inc?.id ?? "", input);
    const deployEdges = g.edges.filter((e) => e.relation === "possibly_caused_by");
    expect(deployEdges.length).toBeGreaterThan(0);
    expect(deployEdges.every((e) => e.status === "suggested")).toBe(true);
    for (const e of g.edges) expect(e.reason.length).toBeGreaterThan(0);
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const e of g.edges) expect(ids.has(e.source) && ids.has(e.target)).toBe(true);
  }, 30_000);
});
