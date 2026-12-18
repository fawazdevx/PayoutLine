import { describe, expect, test } from "bun:test";
import { groupEventsIntoPayments, reconstructAll, reconstructPayment } from "../src/engine/spine/reconstruct";
import { ev, healthyPayout, T } from "./helpers";

const ASOF = T("14:00");

describe("transaction spine", () => {
  test("healthy payout reconstructs as completed with full completeness", () => {
    const p = reconstructPayment(healthyPayout("P1"), ASOF);
    expect(p.id).toBe("P1");
    expect(p.state).toBe("completed");
    expect(p.completeness).toEqual({ present: 7, expected: 7, missingStages: [] });
    expect(p.originalAmount).toEqual({ amount: "10000", currency: "USD" });
    expect(p.currentAmount).toEqual({ amount: "15000000", currency: "NGN" });
    expect(p.destinationCurrency).toBe("NGN");
    expect(p.flags).toEqual([]);
  });

  test("ISC-15: events join transitively across references", () => {
    const evs = [
      ev({ paymentId: "P9", e2e: "E9", stage: "funding", status: "succeeded", at: T("10:00"), amount: ["100", "USD"] }),
      ev({ e2e: "E9", providerRef: "PR9", stage: "payout_instruction", status: "pending", at: T("10:05") }),
      ev({ providerRef: "PR9", txHash: "0xabcdef0123456789abcdef", stage: "recipient_credit", status: "succeeded", at: T("10:09") }),
    ];
    const groups = groupEventsIntoPayments(evs);
    expect(groups.size).toBe(1);
    const p = reconstructAll(evs, ASOF)[0];
    expect(p?.id).toBe("P9");
    expect(p?.refs.txHashes).toEqual(["0xabcdef0123456789abcdef"]);
  });

  test("provider refs are namespaced by provider", () => {
    const evs = [
      ev({ paymentId: "A", providerRef: "123", provider: "ProviderA", stage: "payout_instruction", status: "pending", at: T("10:00") }),
      ev({ paymentId: "B", providerRef: "123", provider: "ProviderB", stage: "payout_instruction", status: "pending", at: T("10:00") }),
    ];
    expect(groupEventsIntoPayments(evs).size).toBe(2);
  });

  test("ISC-16: out-of-order arrival is flagged and the spine orders by occurrence", () => {
    const evs = healthyPayout("P2");
    // Confirmation ingested before the payout instruction events.
    const credit = evs[7];
    if (credit) credit.ingestedAt = T("10:01");
    const p = reconstructPayment(evs, ASOF);
    expect(p.flags.map((f) => f.code)).toContain("out_of_order_arrival");
    expect(p.events[p.events.length - 1]?.stage).toBe("recipient_credit");
    expect(p.state).toBe("completed");
  });

  test("ISC-16: causal violation when a later stage succeeds before an earlier stage starts", () => {
    const evs = [
      ev({ paymentId: "P3", stage: "funding", status: "succeeded", at: T("10:00"), amount: ["100", "USD"] }),
      ev({ paymentId: "P3", stage: "recipient_credit", status: "succeeded", at: T("10:01") }),
      ev({ paymentId: "P3", stage: "payout_instruction", status: "succeeded", at: T("10:05") }),
    ];
    const p = reconstructPayment(evs, ASOF);
    expect(p.flags.some((f) => f.code === "causal_violation")).toBe(true);
  });

  test("ISC-17: duplicate deliveries are excluded", () => {
    const evs = healthyPayout("P4");
    const dup = ev({ paymentId: "P4", providerRef: "PA-P4", stage: "payout_instruction", status: "succeeded", at: T("10:06"), amount: ["15000000", "NGN"] });
    const p = reconstructPayment([...evs, dup], ASOF);
    expect(p.flags.find((f) => f.code === "duplicate_delivery")?.eventIds).toEqual([dup.id]);
    expect(p.events.find((e) => e.eventId === dup.id)?.duplicateOf).toBeDefined();
    const payoutLeg = p.legs.find((l) => l.stage === "payout_instruction");
    expect(payoutLeg?.attempts.length).toBe(1);
    expect(p.state).toBe("completed");
  });

  test("ISC-18: failed attempt followed by a successful retry reads succeeded", () => {
    const evs = [
      ev({ paymentId: "P5", stage: "funding", status: "succeeded", at: T("10:00"), amount: ["100", "USD"], route: "domestic_payout" }),
      ev({ paymentId: "P5", providerRef: "R1", stage: "payout_instruction", status: "pending", at: T("10:01"), route: "domestic_payout" }),
      ev({ paymentId: "P5", providerRef: "R1", stage: "payout_instruction", status: "failed", at: T("10:02"), errorCode: "TIMEOUT", route: "domestic_payout" }),
      ev({ paymentId: "P5", providerRef: "R2", stage: "payout_instruction", status: "pending", at: T("10:03"), route: "domestic_payout" }),
      ev({ paymentId: "P5", providerRef: "R2", stage: "payout_instruction", status: "succeeded", at: T("10:04"), route: "domestic_payout" }),
    ];
    const p = reconstructPayment(evs, T("10:10"));
    const leg = p.legs.find((l) => l.stage === "payout_instruction");
    expect(leg?.attempts.map((a) => a.state)).toEqual(["failed", "succeeded"]);
    expect(leg?.state).toBe("succeeded");
    expect(p.state).not.toBe("failed");
  });

  test("ISC-19: missing stages are listed and gaps flagged", () => {
    const evs = healthyPayout("P6").filter((e) => e.stage !== "ledger_reservation");
    const p = reconstructPayment(evs, ASOF);
    expect(p.completeness.missingStages).toEqual(["ledger_reservation"]);
    expect(p.completeness.present).toBe(6);
    expect(p.flags.some((f) => f.code === "missing_stage" && f.stage === "ledger_reservation")).toBe(true);
  });

  test("ISC-20: provider success with no downstream evidence reads unverified", () => {
    const evs = healthyPayout("P7").filter((e) => e.stage !== "recipient_institution" && e.stage !== "recipient_credit");
    expect(reconstructPayment(evs, T("10:20")).state).toBe("in_flight");
    const p = reconstructPayment(evs, T("12:00"));
    expect(p.state).toBe("unverified");
    expect(p.flags.some((f) => f.code === "success_without_downstream")).toBe(true);
  });

  test("stuck when pending without progress past the stale window", () => {
    const evs = healthyPayout("P8").slice(0, 5);
    const p = reconstructPayment(evs, T("12:00"));
    expect(p.state).toBe("stuck");
    expect(p.errorSignature).toBe("payout_instruction:pending:no_progress");
  });

  test("ISC-21: reversal after settlement reads reversed", () => {
    const evs = [...healthyPayout("P10"), ev({ paymentId: "P10", stage: "reversal", status: "succeeded", at: T("11:00"), amount: ["15000000", "NGN"] })];
    const p = reconstructPayment(evs, ASOF);
    expect(p.state).toBe("reversed");
    expect(p.flags.some((f) => f.code === "reversal_after_settlement")).toBe(true);
    expect(p.legs.find((l) => l.stage === "reversal")?.state).toBe("succeeded");
  });

  test("partial credit reads partially_completed", () => {
    const evs = healthyPayout("P11");
    const credit = evs[7];
    if (credit) credit.amount = { amount: "9000000", currency: "NGN" };
    expect(reconstructPayment(evs, ASOF).state).toBe("partially_completed");
  });

  test("failed without later success reads failed with error signature", () => {
    const evs = [
      ev({ paymentId: "P12", stage: "funding", status: "succeeded", at: T("10:00"), amount: ["100", "USD"] }),
      ev({ paymentId: "P12", stage: "authorization", status: "failed", at: T("10:01"), errorCode: "INSUFFICIENT_FUNDS" }),
    ];
    const p = reconstructPayment(evs, ASOF);
    expect(p.state).toBe("failed");
    expect(p.errorSignature).toBe("authorization:failed:INSUFFICIENT_FUNDS");
  });

  test("unexpected transition within an attempt is flagged", () => {
    const evs = [
      ev({ paymentId: "P13", providerRef: "X", stage: "payout_instruction", status: "succeeded", at: T("10:00") }),
      ev({ paymentId: "P13", providerRef: "X", stage: "payout_instruction", status: "pending", at: T("10:01") }),
    ];
    expect(reconstructPayment(evs, ASOF).flags.some((f) => f.code === "unexpected_transition")).toBe(true);
  });

  test("ISC-22: spine events keep provenance fields", () => {
    const p = reconstructPayment(healthyPayout("P14"), ASOF);
    for (const e of p.events) {
      expect(e.source).toBeTruthy();
      expect(e.sourceEventId).toBeTruthy();
      expect(e.rawEventId).toBeTruthy();
      expect(e.occurredAt).toBeTruthy();
      expect(e.ingestedAt).toBeTruthy();
      expect(e.normalizationVersion).toBe(1);
      expect(e.integrity.rawSha256).toHaveLength(64);
      expect(e.integrity.canonicalSha256).toHaveLength(64);
    }
  });

  test("ISC-23: reconstruction is deterministic under input shuffles", () => {
    const evs = [
      ...healthyPayout("Q1"),
      ...healthyPayout("Q2", "10:30").slice(0, 5),
      ev({ paymentId: "Q1", providerRef: "PA-Q1", stage: "payout_instruction", status: "succeeded", at: T("10:05"), amount: ["15000000", "NGN"] }),
      ev({ paymentId: "Q3", stage: "funding", status: "succeeded", at: T("09:00"), amount: ["5", "USD"] }),
    ];
    const baseline = JSON.stringify(reconstructAll(evs, ASOF));
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let i = 0; i < 50; i++) {
      const shuffled = [...evs].sort(() => rand() - 0.5);
      expect(JSON.stringify(reconstructAll(shuffled, ASOF))).toBe(baseline);
    }
  });
});
