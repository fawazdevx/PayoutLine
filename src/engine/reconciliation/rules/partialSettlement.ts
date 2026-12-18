import { fromJSON, sub, toDecimalString, toJSON } from "../../../domain/money";
import type { ReconciliationRule } from "../rule";

export const partialSettlement: ReconciliationRule = {
  id: "partial_settlement",
  name: "Partial settlement",
  description: "The recipient was credited a different amount than the payout instruction: less (partial) or more (overcredit).",
  determinism: "deterministic",
  procedure: [
    "Confirm the credited amount with the recipient institution's statement or the provider.",
    "Check for intermediary bank charges or a split payout.",
    "Decide between topping up the recipient and recovering the remainder; record the decision on the incident.",
  ],
  evaluate({ payment }) {
    const instructed = payment.legs.find((l) => l.stage === "payout_instruction")?.amount;
    const creditLeg = payment.legs.find((l) => l.stage === "recipient_credit");
    const credited = creditLeg?.state === "succeeded" ? creditLeg.amount : undefined;
    if (!instructed || !credited || instructed.currency !== credited.currency) return [];
    const diff = sub(fromJSON(instructed), fromJSON(credited));
    if (diff.amount === 0n) return [];
    const over = diff.amount < 0n;
    const gap = over ? sub(fromJSON(credited), fromJSON(instructed)) : diff;
    return [
      {
        key: over ? "overcredit" : "credit",
        title: over ? "Recipient credited more than instructed" : "Recipient credited less than instructed",
        severity: over ? "critical" : "high",
        expected: `${toDecimalString(fromJSON(instructed))} ${instructed.currency} credited`,
        observed: `${toDecimalString(fromJSON(credited))} ${credited.currency} credited`,
        difference: `${toDecimalString(gap)} ${gap.currency} ${over ? "over" : "short"}`,
        differenceAmount: toJSON(gap),
        sourceRecordIds: payment.events.filter((e) => !e.duplicateOf && (e.stage === "payout_instruction" || e.stage === "recipient_credit")).map((e) => e.eventId),
        explanation: "Credited amount is compared with the payout instruction amount in the same currency.",
      },
    ];
  },
};
