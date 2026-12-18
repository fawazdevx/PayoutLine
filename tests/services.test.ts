import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";
import { runAction } from "../src/actions";
import { invoke } from "../src/api/handlers";
import { SCENARIOS } from "../src/demo/generate";
import { seedDemo } from "../src/services/demo";
import { executeImport, reprocessRaw } from "../src/services/ingestion";
import { generateReport, reportToCsv, reportToMarkdown } from "../src/services/reports";
import { MemorySecretStore } from "../src/services/settings";
import { MemoryRepository } from "../src/storage/memory";
import { migrations } from "../src/storage/schema";
import { makeCtx } from "./ctx";

const deps = { secrets: new MemorySecretStore() };
const draftIdFor = async (ctx: ReturnType<typeof makeCtx>, id?: string) => {
  const r = await invoke("draftIssue", { targetType: "incident", targetId: id }, ctx, deps);
  return r.ok ? (r.data as { draftId: string }).draftId : "";
};

describe("audit (ISC-40)", () => {
  test("every write operation appends an audit event naming the actor", async () => {
    const ctx = makeCtx({ isSiteAdmin: true, accountId: "acct-audit" });
    await seedDemo(ctx, { skipRoleCheck: true });
    const inc = (await ctx.repo.listIncidents(ctx.workspaceId))[0];
    const f = (await ctx.repo.queryFindings(ctx.workspaceId, { limit: 1 })).items[0];
    const writes: Array<[string, Record<string, unknown>, string]> = [
      ["createJiraIssue", { targetType: "incident", targetId: inc?.id, projectKey: "OPS", confirmed: true, draftId: await draftIdFor(ctx, inc?.id) }, "jira.issue_create_failed"],
      ["rerunReconciliation", {}, "reconciliation.run"],
      ["setIncidentStatus", { id: inc?.id, status: "investigating" }, "incident.status_changed"],
      ["decideHypothesis", { incidentId: inc?.id, hypothesisId: inc?.hypotheses[0]?.id, status: "rejected" }, "hypothesis.decided"],
      ["setFindingStatus", { id: f?.id, status: "acknowledged" }, "finding.status_changed"],
      ["updateSettings", { maskCustomerData: true }, "settings.updated"],
      ["rotateWebhookSecret", {}, "webhook.secret_rotated"],
      ["generateReport", { type: "operations" }, "report.generated"],
      ["resetDemo", { reseed: false }, "demo.reset"],
    ];
    for (const [name, payload, action] of writes) {
      const r = await invoke(name, payload, ctx, deps);
      expect({ name, ok: r.ok }).toEqual({ name, ok: true });
      const log = await ctx.repo.listAudit(ctx.workspaceId, 1000);
      expect(log.some((a) => a.action === action && a.actor === "acct-audit")).toBe(true);
    }
    expect((await ctx.repo.listAudit(ctx.workspaceId, 1000)).some((a) => a.action === "import.completed")).toBe(true);
  }, 60_000);
});

describe("privacy (ISC-41)", () => {
  test("no raw customer email or full wallet address reaches agent output", async () => {
    const ctx = makeCtx();
    await seedDemo(ctx, { skipRoleCheck: true });
    const b = await ctx.repo.getPayment(ctx.workspaceId, SCENARIOS.B.paymentId);
    const outputs = await Promise.all([
      runAction("investigatePayment", ctx, { paymentId: SCENARIOS.B.paymentId }),
      runAction("searchPayments", ctx, { query: SCENARIOS.B.paymentId }),
      runAction("retrieveEvidence", ctx, { paymentId: SCENARIOS.B.paymentId }),
    ]);
    const text = JSON.stringify(outputs);
    expect(text).not.toMatch(/customer-[a-z0-9]+@example\.test/);
    if (b?.walletAddress) expect(text).not.toContain(b.walletAddress);
    expect(b?.customerRef).toMatch(/^cus_[0-9a-f]{16}$/);
  }, 30_000);
});

describe("reports (ISC-62, ISC-63)", () => {
  const ctx = makeCtx({ isSiteAdmin: true });
  beforeAll(async () => {
    await seedDemo(ctx, { skipRoleCheck: true });
  }, 30_000);

  test("all six types generate; every statement is tagged, and facts and calculations cite sources or are computed", async () => {
    const inc = (await ctx.repo.listIncidents(ctx.workspaceId))[0];
    const scopes: Record<string, string | undefined> = { payment: SCENARIOS.F.paymentId, incident: inc?.id, provider: "Provider A" };
    for (const type of ["payment", "incident", "reconciliation", "provider", "exposure", "operations"] as const) {
      const r = await generateReport(ctx, type, scopes[type]);
      expect(r.sections.length).toBeGreaterThan(0);
      expect(r.demo).toBe(true);
      for (const s of r.sections) for (const st of s.statements) expect(["fact", "calculation", "interpretation"]).toContain(st.kind);
      for (const s of r.sections) for (const st of s.statements.filter((x) => x.kind === "fact")) expect(st.sources.length).toBeGreaterThan(0);
    }
  });

  test("Markdown tags every statement and flags demo data; CSV is formula-safe", async () => {
    const r = await generateReport(ctx, "payment", SCENARIOS.B.paymentId);
    const md = reportToMarkdown(r);
    expect(md).toContain("**DEMO DATA**");
    for (const line of md.split("\n").filter((l) => l.startsWith("- "))) expect(line).toMatch(/^- \*\*(FACT|CALC|INTERPRETATION)\*\*/);
    const evil = { ...r, sections: [{ heading: "x", statements: [{ text: "=CMD()", kind: "fact" as const, sources: ["s"] }] }] };
    expect(reportToCsv(evil)).toContain(`"'=CMD()"`);
  });
});

describe("raw records and demo reset (ISC-9, ISC-61)", () => {
  test("reprocessing re-normalizes from stored raw rows without changing them", async () => {
    const ctx = makeCtx({ isSiteAdmin: true });
    const csv = "event_id,payment_id,provider,stage,status,occurred_at,amount,currency\ne1,P-9,Provider X,funding,succeeded,2026-12-17T10:00:00Z,5.00,USD";
    const { job } = await executeImport(ctx, { fileName: "a.csv", content: csv, kind: "provider_events", sourceName: "S" });
    const before = await ctx.repo.listRawEventsByJob(ctx.workspaceId, job.id);
    const r = await reprocessRaw(ctx, job.id);
    expect(r.reprocessed).toBe(1);
    expect(await ctx.repo.listRawEventsByJob(ctx.workspaceId, job.id)).toEqual(before);
    expect((await ctx.repo.listCanonicalEvents(ctx.workspaceId)).length).toBe(1);
  });

  test("demo reset removes demo records and keeps real ones", async () => {
    const ctx = makeCtx({ isSiteAdmin: true, repo: new MemoryRepository() });
    await executeImport(ctx, {
      fileName: "real.csv",
      content: "event_id,payment_id,provider,stage,status,occurred_at,amount,currency\nr1,REAL-1,Provider X,funding,succeeded,2026-12-17T10:00:00Z,5.00,USD",
      kind: "provider_events",
      sourceName: "Real",
    });
    await seedDemo(ctx);
    const r = await invoke("resetDemo", { reseed: false }, ctx, deps);
    expect(r.ok).toBe(true);
    const left = await ctx.repo.listAllPayments(ctx.workspaceId);
    expect(left.map((p) => p.id)).toEqual(["REAL-1"]);
    expect(await ctx.repo.getMeta(ctx.workspaceId, "demo_clock")).toBeFalsy();
  }, 30_000);
});

test("migrations run twice on the same database without error (ISC-38)", () => {
  const db = new Database(":memory:");
  for (let i = 0; i < 2; i++) for (const m of migrations("sqlite")) db.run(m.sql);
  const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
  expect(tables.length).toBeGreaterThanOrEqual(18);
});
