import { describe, expect, test } from "bun:test";
import type { CanonicalEvent } from "../src/domain/types";
import { DEFAULT_RECON_CONFIG, type LedgerEntry, type ReconciliationConfig, type RuleId } from "../src/domain/types";
import { RULES, runReconciliation } from "../src/engine/reconciliation";
import { reconstructAll } from "../src/engine/spine/reconstruct";
import { ev, healthyPayout, T } from "./helpers";

const ASOF = T("14:00");

function run(events: CanonicalEvent[], ledger: LedgerEntry[] = [], config: ReconciliationConfig = DEFAULT_RECON_CONFIG, asOf = ASOF) {
  const payments = reconstructAll(events, asOf);
  return runReconciliation({ workspaceId: "ws1", payments, ledger, config, asOf, now: "2026-12-01T14:00:00.000Z", triggeredBy: "test" });
}

function rules(events: CanonicalEvent[], ledger: LedgerEntry[] = [], config?: ReconciliationConfig, asOf?: string): RuleId[] {
  return run(events, ledger, config, asOf).findings.map((f) => f.ruleId);
}

function led(paymentRef: string, entryRef: string, direction: "debit" | "credit", amount: string, currency: string, entryType: LedgerEntry["entryType"], account = "payouts"): LedgerEntry {
  return {
    id: `led_${entryRef}`,
    workspaceId: "ws1",
    paymentRef,
    entryRef,
    account,
    direction,
    amount: { amount, currency },
    entryType,
    postedAt: T("10:05"),
    rawEventId: `raw_${entryRef}`,
    demo: false,
  };
}

const balancedLedger = (pid: string) => [
  led(pid, `${pid}-1`, "debit", "10000", "USD", "reservation", "customer"),
  led(pid, `${pid}-2`, "credit", "10000", "USD", "reservation", "clearing"),
  led(pid, `${pid}-3`, "debit", "15000000", "NGN", "payout", "clearing_ngn"),
  led(pid, `${pid}-4`, "credit", "15000000", "NGN", "payout", "recipient_ngn"),
];

describe("rule catalogue (ISC-24)", () => {
  test("fourteen rules with unique ids, names and procedures", () => {
    expect(RULES).toHaveLength(14);
    expect(new Set(RULES.map((r) => r.id)).size).toBe(14);
    for (const r of RULES) {
      expect(r.name.length).toBeGreaterThan(3);
      expect(r.procedure.length).toBeGreaterThan(0);
    }
  });

  test("a healthy, balanced payment raises no finding", () => {
    expect(rules(healthyPayout("H1"), balancedLedger("H1"))).toEqual([]);
  });
});

describe("individual rules", () => {
  test("missing_leg", () => {
    expect(rules(healthyPayout("A").filter((e) => e.stage !== "authorization"))).toContain("missing_leg");
    expect(rules(healthyPayout("A2"))).not.toContain("missing_leg");
  });

  test("duplicate_event", () => {
    const evs = healthyPayout("B");
    const dup = { ...ev({ paymentId: "B", providerRef: "PA-B", stage: "payout_instruction", status: "succeeded", at: T("10:05"), amount: ["15000000", "NGN"] }) };
    expect(rules([...evs, dup])).toContain("duplicate_event");
    expect(rules([...evs, dup])).not.toContain("duplicate_settlement");
  });

  test("duplicate_settlement from two distinct successful attempts", () => {
    const evs = healthyPayout("C");
    const second = ev({ paymentId: "C", providerRef: "PA-C-RETRY", stage: "payout_instruction", status: "succeeded", at: T("10:06"), amount: ["15000000", "NGN"] });
    const r = run([...evs, second]);
    const f = r.findings.find((x) => x.ruleId === "duplicate_settlement");
    expect(f?.severity).toBe("critical");
    expect(f?.differenceAmount).toEqual({ amount: "15000000", currency: "NGN" });
    expect(rules(evs)).not.toContain("duplicate_settlement");
  });

  test("duplicate_settlement from the ledger", () => {
    const ledger = [...balancedLedger("C2"), led("C2", "C2-5", "credit", "15000000", "NGN", "payout", "recipient_ngn"), led("C2", "C2-6", "debit", "15000000", "NGN", "payout", "clearing_ngn")];
    expect(rules(healthyPayout("C2"), ledger)).toContain("duplicate_settlement");
  });

  test("amount_mismatch", () => {
    const evs = healthyPayout("D");
    const auth = evs[1];
    if (auth) auth.amount = { amount: "9900", currency: "USD" };
    const r = run(evs);
    const diffs = r.findings
      .filter((x) => x.ruleId === "amount_mismatch")
      .map((x) => x.differenceAmount?.amount)
      .sort();
    // funding→authorization is 100 short; authorization→ledger is 100 over.
    expect(diffs).toEqual(["-100", "100"]);
    expect(rules(healthyPayout("D2"))).not.toContain("amount_mismatch");
  });

  test("fx_discrepancy respects the configured tolerance (ISC-27)", () => {
    const evs = healthyPayout("E");
    const fx = evs[3];
    if (fx) fx.counterAmount = { amount: "14850000", currency: "NGN" }; // 1% short
    expect(rules(evs)).toContain("fx_discrepancy");
    expect(rules(evs, [], { ...DEFAULT_RECON_CONFIG, fxToleranceBps: 150 })).not.toContain("fx_discrepancy");
    const f = run(evs).findings.find((x) => x.ruleId === "fx_discrepancy");
    expect(f?.difference).toContain("-100.00 bps");
    expect(f?.determinism).toBe("threshold");
  });

  test("fee_discrepancy against a fee schedule", () => {
    const evs = healthyPayout("F");
    const payout = evs[5];
    if (payout) payout.fee = { amount: "30000", currency: "NGN" };
    const config = { ...DEFAULT_RECON_CONFIG, feeSchedules: { ProviderA: { bps: 10, fixedMinor: 10000 } } };
    // expected = 15,000,000 * 10bps = 15,000 + 10,000 = 25,000 minor; observed 30,000
    const f = run(evs, [], config).findings.find((x) => x.ruleId === "fee_discrepancy");
    expect(f?.differenceAmount).toEqual({ amount: "5000", currency: "NGN" });
    if (payout) payout.fee = { amount: "25000", currency: "NGN" };
    expect(rules(evs, [], config)).not.toContain("fee_discrepancy");
  });

  test("missing_confirmation and stale_state", () => {
    const unverified = healthyPayout("G").slice(0, 6);
    expect(rules(unverified)).toContain("missing_confirmation");
    const stuck = healthyPayout("G2").slice(0, 5);
    const r = rules(stuck);
    expect(r).toContain("stale_state");
    expect(r).not.toContain("missing_confirmation");
    expect(rules(healthyPayout("G3").slice(0, 5), [], undefined, T("10:30"))).toEqual([]);
  });

  test("inconsistent_provider_ref", () => {
    const evs = [
      ev({ paymentId: "I1", e2e: "SHARED", stage: "funding", status: "succeeded", at: T("10:00"), amount: ["100", "USD"] }),
      ev({ paymentId: "I2", e2e: "SHARED", stage: "authorization", status: "succeeded", at: T("10:01"), amount: ["100", "USD"] }),
    ];
    expect(rules(evs)).toContain("inconsistent_provider_ref");
    expect(rules(healthyPayout("I3"))).not.toContain("inconsistent_provider_ref");
  });

  test("partial_settlement", () => {
    const evs = healthyPayout("J");
    const credit = evs[7];
    if (credit) credit.amount = { amount: "10000000", currency: "NGN" };
    const f = run(evs).findings.find((x) => x.ruleId === "partial_settlement");
    expect(f?.differenceAmount).toEqual({ amount: "5000000", currency: "NGN" });
    expect(rules(healthyPayout("J2"))).not.toContain("partial_settlement");
  });

  test("reversed_payment and ledger reversal check", () => {
    const evs = [...healthyPayout("K"), ev({ paymentId: "K", stage: "reversal", status: "succeeded", at: T("11:00"), amount: ["15000000", "NGN"] })];
    const r = rules(evs, balancedLedger("K"));
    expect(r).toContain("reversed_payment");
    expect(r).toContain("ledger_inconsistency");
    expect(rules(healthyPayout("K2"), balancedLedger("K2"))).not.toContain("reversed_payment");
  });

  test("ledger_inconsistency on unbalanced postings; silent without ledger data", () => {
    const ledger = balancedLedger("L").slice(0, 3);
    expect(rules(healthyPayout("L"), ledger)).toContain("ledger_inconsistency");
    expect(rules(healthyPayout("L2"))).not.toContain("ledger_inconsistency");
  });

  test("unexpected_transition", () => {
    const evs = [
      ev({ paymentId: "M", stage: "funding", status: "succeeded", at: T("10:00"), amount: ["100", "USD"] }),
      ev({ paymentId: "M", providerRef: "X", stage: "payout_instruction", status: "succeeded", at: T("10:01") }),
      ev({ paymentId: "M", providerRef: "X", stage: "payout_instruction", status: "pending", at: T("10:02") }),
    ];
    expect(rules(evs)).toContain("unexpected_transition");
    expect(rules(healthyPayout("M2"))).not.toContain("unexpected_transition");
  });

  test("broken_relationship: payout without funding", () => {
    const evs = healthyPayout("N").filter((e) => e.stage !== "funding");
    expect(rules(evs)).toContain("broken_relationship");
    expect(rules(healthyPayout("N2"))).not.toContain("broken_relationship");
  });
});

describe("findings (ISC-25, ISC-26)", () => {
  test("every finding carries the full evidence shape", () => {
    const evs = [...healthyPayout("Z").slice(0, 5), ...healthyPayout("Y").filter((e) => e.stage !== "authorization")];
    for (const f of run(evs).findings) {
      for (const k of ["id", "paymentId", "severity", "ruleId", "expected", "observed", "detectedAt", "determinism", "explanation"] as const) {
        expect(f[k]).toBeTruthy();
      }
      expect(f.sourceRecordIds.length).toBeGreaterThanOrEqual(0);
      expect(f.procedure.length).toBeGreaterThan(0);
    }
  });

  test("reruns produce identical finding sets", () => {
    const evs = [...healthyPayout("R1").slice(0, 5), ...healthyPayout("R2").slice(0, 6)];
    const a = run(evs).findings.map(({ runId: _r, detectedAt: _d, ...rest }) => rest);
    const b = run([...evs].reverse()).findings.map(({ runId: _r, detectedAt: _d, ...rest }) => rest);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  test("disabled rules are skipped and the run records its config", () => {
    const evs = healthyPayout("S").slice(0, 5);
    const config = { ...DEFAULT_RECON_CONFIG, disabledRules: ["stale_state" as RuleId] };
    const r = run(evs, [], config);
    expect(r.findings.map((f) => f.ruleId)).not.toContain("stale_state");
    expect(r.run.config.disabledRules).toEqual(["stale_state"]);
    expect(r.run.inputDigest).toHaveLength(64);
  });
});
