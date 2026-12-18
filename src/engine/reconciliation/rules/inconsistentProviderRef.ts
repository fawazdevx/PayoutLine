import type { FindingDraft, ReconciliationRule } from "../rule";

export const inconsistentProviderRef: ReconciliationRule = {
  id: "inconsistent_provider_ref",
  name: "Inconsistent provider references",
  description: "References disagree: different payment ids joined through shared references, or downstream confirmations for a provider reference that is not the payout's current one.",
  determinism: "deterministic",
  procedure: [
    "Confirm which reference the provider considers authoritative for this payment.",
    "Check whether two internal payments were mapped to one provider transfer (or vice versa).",
    "Correct the mapping in the source system and re-import.",
  ],
  evaluate({ payment }) {
    const out: FindingDraft[] = [];
    const conflict = payment.flags.find((f) => f.code === "conflicting_payment_ids");
    if (conflict) {
      out.push({
        key: "payment_ids",
        title: "Several payment ids joined into one payment",
        severity: "high",
        expected: "One internal payment id per money movement",
        observed: `Payment ids ${payment.refs.paymentIds.join(", ")} share other references`,
        sourceRecordIds: conflict.eventIds,
        explanation: conflict.message,
      });
    }
    const payout = payment.legs.find((l) => l.stage === "payout_instruction");
    const current = payout?.providerRef;
    if (current) {
      const downstream = payment.events.filter(
        (e) => !e.duplicateOf && (e.stage === "recipient_institution" || e.stage === "recipient_credit") && e.refs.providerRef && e.refs.providerRef !== current && e.provider === payment.provider,
      );
      if (downstream.length > 0) {
        out.push({
          key: "downstream_ref",
          title: "Confirmation references a superseded payout attempt",
          severity: "medium",
          expected: `Downstream events reference ${current}`,
          observed: `Downstream events reference ${[...new Set(downstream.map((e) => e.refs.providerRef))].join(", ")}`,
          sourceRecordIds: downstream.map((e) => e.eventId),
          explanation: "The recipient-side confirmation belongs to an earlier payout attempt than the one currently recorded as authoritative.",
        });
      }
    }
    return out;
  },
};
