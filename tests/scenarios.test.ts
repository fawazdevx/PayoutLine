import { beforeAll, describe, expect, test } from "bun:test";
import { DEMO_DEPLOY, generateDemo, SCENARIOS } from "../src/demo/generate";
import type { Incident, Payment, ReconciliationFinding } from "../src/domain/types";
import { seedDemo } from "../src/services/demo";
import { makeCtx } from "./ctx";

let payments: Payment[] = [];
let findings: ReconciliationFinding[] = [];
let incidents: Incident[] = [];
const data = generateDemo();

beforeAll(async () => {
  const ctx = makeCtx();
  await seedDemo(ctx, { skipRoleCheck: true });
  payments = await ctx.repo.listAllPayments(ctx.workspaceId);
  findings = (await ctx.repo.queryFindings(ctx.workspaceId, { limit: 500 })).items;
  incidents = await ctx.repo.listIncidents(ctx.workspaceId);
}, 30_000);

const pay = (id: string) => payments.find((p) => p.id === id);
const rulesFor = (id: string) => findings.filter((f) => f.paymentId === id).map((f) => f.ruleId);

describe("demo scenarios (ISC-60)", () => {
  test("generation is deterministic", () => {
    expect(JSON.stringify(generateDemo())).toBe(JSON.stringify(data));
  });

  test("every record is demo data", () => {
    expect(payments.length).toBeGreaterThan(200);
    expect(payments.every((p) => p.demo)).toBe(true);
  });

  test("A: missing payout confirmation reads unverified with a missing_confirmation finding", () => {
    expect(pay(SCENARIOS.A.paymentId)?.state).toBe("unverified");
    expect(rulesFor(SCENARIOS.A.paymentId)).toContain("missing_confirmation");
  });

  test("B: duplicate settlement is critical, the re-delivered event is a duplicate", () => {
    const r = rulesFor(SCENARIOS.B.paymentId);
    expect(r).toContain("duplicate_settlement");
    expect(r).toContain("duplicate_event");
    expect(findings.find((f) => f.paymentId === SCENARIOS.B.paymentId && f.ruleId === "duplicate_settlement")?.severity).toBe("critical");
  });

  test("C: FX discrepancy beyond tolerance; C2: fee over schedule", () => {
    expect(rulesFor(SCENARIOS.C.paymentId)).toContain("fx_discrepancy");
    expect(rulesFor("PMT-1217-C002")).toContain("fee_discrepancy");
  });

  test("D: out-of-order arrival flagged, payment still completed", () => {
    const p = pay(SCENARIOS.D.paymentId);
    expect(p?.flags.map((f) => f.code)).toContain("out_of_order_arrival");
    expect(p?.state).toBe("completed");
  });

  test("F: partial payout then reversal, with ledger difference", () => {
    expect(pay(SCENARIOS.F.paymentId)?.state).toBe("reversed");
    const r = rulesFor(SCENARIOS.F.paymentId);
    expect(r).toContain("partial_settlement");
    expect(r).toContain("reversed_payment");
    expect(r).toContain("ledger_inconsistency");
  });

  test("G: healthy payment is completed with no findings", () => {
    expect(pay(SCENARIOS.G.paymentId)?.state).toBe("completed");
    expect(rulesFor(SCENARIOS.G.paymentId)).toEqual([]);
  });

  test("healthy background payments raise no findings", () => {
    const flagged = new Set(findings.map((f) => f.paymentId));
    const healthy = payments.filter((p) => p.state === "completed" && !p.id.match(/-[A-G]00\d$/));
    const noisy = healthy.filter((p) => flagged.has(p.id));
    expect(noisy.map((p) => `${p.id}:${rulesFor(p.id).join(",")}`)).toEqual([]);
  });
});

describe("incident cohorts (ISC-28 – ISC-32)", () => {
  const cohortE = () => incidents.find((i) => i.paymentIds.includes(data.cohortE[0] ?? ""));

  test("E: the cohort is exactly the injected stuck payments (precision and recall 1)", () => {
    const inc = cohortE();
    expect(inc).toBeDefined();
    expect([...(inc?.paymentIds ?? [])].sort()).toEqual([...data.cohortE].sort());
    for (const id of data.controlE) expect(inc?.paymentIds).not.toContain(id);
  });

  test("E: shared attributes carry statistics; the processor version is distinguishing", () => {
    const inc = cohortE();
    const proc = inc?.sharedAttributes.find((s) => s.attribute === "webhookProcessor");
    expect(proc?.value).toBe(`${DEMO_DEPLOY.service}@${DEMO_DEPLOY.version}`);
    expect(Number(proc?.zScore)).toBeGreaterThan(3);
    for (const s of inc?.sharedAttributes ?? []) {
      expect(s.support).toBeGreaterThan(0);
      expect(s.lift).toBeTruthy();
      expect(s.zScore).toBeTruthy();
    }
    expect(inc?.differingAttributes.some((d) => d.attribute === "corridor")).toBe(true);
  });

  test("E: the deployment is the leading hypothesis, strong only because of the version split", () => {
    const inc = cohortE();
    const deploy = inc?.hypotheses.find((h) => h.category === "deployment" && h.title.includes(DEMO_DEPLOY.version));
    expect(deploy).toBeDefined();
    expect(deploy?.status).toBe("hypothesis");
    expect(deploy?.strength).toBe("strong");
    expect(deploy?.scoreBreakdown.some((b) => b.factor === "version split" && b.points > 0)).toBe(true);
    expect(deploy?.contradicting.length).toBeGreaterThanOrEqual(0);
    expect(deploy?.missingEvidence.length).toBeGreaterThan(0);
    // The unrelated orchestrator deploy is timing-only: never stronger than weak.
    const orchestrator = inc?.hypotheses.find((h) => h.title.includes("payout-orchestrator"));
    expect(orchestrator?.strength).toBe("weak");
    expect(inc?.hypotheses.every((h) => h.status === "hypothesis")).toBe(true);
  });

  test("Provider B bank outage forms its own cohort with no deployment hypothesis", () => {
    const inc = incidents.find((i) => i.paymentIds.includes(data.cohortB2[0] ?? ""));
    expect(inc).toBeDefined();
    expect([...(inc?.paymentIds ?? [])].sort()).toEqual([...data.cohortB2].sort());
    expect(inc?.hypotheses.some((h) => h.category === "deployment")).toBe(false);
  });

  test("isolated failures with different causes do not form a cohort", () => {
    const authFails = payments.filter((p) => p.state === "failed" && p.errorSignature?.startsWith("authorization"));
    expect(authFails.length).toBe(3);
    for (const p of authFails) expect(incidents.some((i) => i.paymentIds.includes(p.id))).toBe(false);
  });

  test("ISC-33: exposure counts each cohort payment once, per currency", () => {
    const inc = cohortE();
    const principal = inc?.exposure.lines.filter((l) => l.category !== "potential_duplicate") ?? [];
    const counted = principal.flatMap((l) => l.paymentIds);
    expect(new Set(counted).size).toBe(counted.length);
    expect(counted.length).toBe(inc?.paymentIds.length ?? -1);
    expect(new Set(principal.map((l) => l.currency)).size).toBeGreaterThan(1);
  });
});
