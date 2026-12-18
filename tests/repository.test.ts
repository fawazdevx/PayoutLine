import { describe, expect, test } from "bun:test";
import { generateDemo, SCENARIOS } from "../src/demo/generate";
import { seedDemo } from "../src/services/demo";
import { MemoryRepository } from "../src/storage/memory";
import type { Repository } from "../src/storage/repository";
import { migrations } from "../src/storage/schema";
import { createSqliteRepository } from "../src/storage/sqlite";
import { makeCtx } from "./ctx";

const backends: Array<[string, () => Repository]> = [
  ["memory", () => new MemoryRepository()],
  ["sqlite (same SQL as Forge)", () => createSqliteRepository()],
];

describe.each(backends)("repository contract: %s", (_name, make) => {
  test("seeded demo yields identical derived state on every backend", async () => {
    const ctx = makeCtx({ repo: make() });
    const r = await seedDemo(ctx, { skipRoleCheck: true });
    expect(r.summary.payments).toBe(360);
    expect(r.summary.incidents).toBe(2);
    const p = await ctx.repo.getPayment(ctx.workspaceId, SCENARIOS.F.paymentId);
    expect(p?.state).toBe("reversed");
  }, 30_000);

  test("ISC-37 tenancy: a second workspace sees nothing of the first", async () => {
    const repo = make();
    const a = makeCtx({ repo, workspaceId: "ws-a" });
    const b = makeCtx({ repo, workspaceId: "ws-b" });
    await seedDemo(a, { skipRoleCheck: true });
    expect(await b.repo.listAllPayments("ws-b")).toEqual([]);
    expect((await b.repo.queryPayments("ws-b", { text: SCENARIOS.A.paymentId })).total).toBe(0);
    expect(await b.repo.getPayment("ws-b", SCENARIOS.A.paymentId)).toBeUndefined();
    expect(await b.repo.listIncidents("ws-b")).toEqual([]);
    expect((await b.repo.queryFindings("ws-b", {})).total).toBe(0);
    expect(await b.repo.listAudit("ws-b")).toEqual([]);
  }, 30_000);

  test("search matches any reference, and filters combine", async () => {
    const ctx = makeCtx({ repo: make() });
    await seedDemo(ctx, { skipRoleCheck: true });
    const b = await ctx.repo.getPayment(ctx.workspaceId, SCENARIOS.B.paymentId);
    const tx = b?.refs.txHashes[0] ?? "";
    expect((await ctx.repo.queryPayments(ctx.workspaceId, { text: tx.slice(0, 20) })).items.map((x) => x.id)).toContain(SCENARIOS.B.paymentId);
    const stuck = await ctx.repo.queryPayments(ctx.workspaceId, { states: ["stuck"], provider: "Provider A", limit: 500 });
    expect(stuck.total).toBe(generateDemo().cohortE.length);
    // LIKE wildcards in user text are literal.
    expect((await ctx.repo.queryPayments(ctx.workspaceId, { text: "%" })).total).toBe(0);
  }, 30_000);

  test("finding status survives a rerun; demo reset removes only demo data", async () => {
    const ctx = makeCtx({ repo: make(), isSiteAdmin: true });
    await seedDemo(ctx, { skipRoleCheck: true });
    const f = (await ctx.repo.queryFindings(ctx.workspaceId, { limit: 1 })).items[0];
    if (!f) throw new Error("no finding");
    await ctx.repo.updateFindingStatus(ctx.workspaceId, f.id, "acknowledged");
    const { rebuild } = await import("../src/services/pipeline");
    await rebuild(ctx, { reason: "test" });
    expect((await ctx.repo.queryFindings(ctx.workspaceId, { limit: 500 })).items.find((x) => x.id === f.id)?.status).toBe("acknowledged");
    const removed = await ctx.repo.deleteDemoData(ctx.workspaceId);
    expect(removed).toBeGreaterThan(0);
    expect(await ctx.repo.listCanonicalEvents(ctx.workspaceId)).toEqual([]);
  }, 30_000);
});

test("migrations are idempotent names and every table's key leads with workspace_id", () => {
  for (const d of ["mysql", "sqlite"] as const) {
    const ms = migrations(d);
    expect(new Set(ms.map((m) => m.name)).size).toBe(ms.length);
    for (const m of ms.filter((x) => x.name.startsWith("v001_create_"))) expect(m.sql).toMatch(/PRIMARY KEY \(workspace_id/);
  }
});
