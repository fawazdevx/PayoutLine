import type { FindingDraft, ReconciliationRule } from "../rule";

export const brokenRelationship: ReconciliationRule = {
  id: "broken_relationship",
  name: "Missing or incorrect transaction relationship",
  description: "The payment's records do not link up: payout activity with no funding, a currency path that breaks between stages, or a later stage recorded before an earlier one.",
  determinism: "deterministic",
  procedure: [
    "Search for the missing parent record by the references shown (end-to-end ref, provider ref).",
    "Check whether the reference mapping changed between systems (e.g. a new id format).",
    "Link the records in the source system or import the missing parent.",
  ],
  evaluate({ payment }) {
    const out: FindingDraft[] = [];
    const live = payment.events.filter((e) => !e.duplicateOf);
    const hasFunding = live.some((e) => e.stage === "funding");
    const hasPayout = live.some((e) => e.stage === "payout_instruction" || e.stage === "recipient_credit" || e.stage === "stablecoin_settlement");
    if (!hasFunding && hasPayout) {
      out.push({
        key: "orphan_payout",
        title: "Payout activity without a funding record",
        severity: "high",
        expected: "A funding event linked to this payout",
        observed: "No funding event shares a reference with this payment",
        sourceRecordIds: live.map((e) => e.eventId),
        explanation: "Money left without a linked source of funds in the imported data.",
      });
    }
    const fx = payment.legs.find((l) => l.stage === "fx_conversion");
    const payout = payment.legs.find((l) => l.stage === "payout_instruction");
    if (fx?.counterAmount && payout?.amount && fx.counterAmount.currency !== payout.amount.currency) {
      out.push({
        key: "currency_path",
        title: "Currency path breaks between FX and payout",
        severity: "high",
        expected: `Payout in ${fx.counterAmount.currency} (FX target)`,
        observed: `Payout in ${payout.amount.currency}`,
        sourceRecordIds: live.filter((e) => e.stage === "fx_conversion" || e.stage === "payout_instruction").map((e) => e.eventId),
        explanation: "The payout currency should be the FX conversion's target currency.",
      });
    }
    for (const f of payment.flags.filter((x) => x.code === "causal_violation")) {
      out.push({
        key: `causal:${f.eventIds.join("|")}`,
        title: "Stage recorded before its prerequisite",
        severity: "medium",
        expected: "Stages occur in route order",
        observed: f.message,
        sourceRecordIds: f.eventIds,
        explanation: "Either clocks disagree between systems or events were attached to the wrong payment.",
      });
    }
    return out;
  },
};
