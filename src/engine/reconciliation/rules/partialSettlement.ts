import { fromJSON, sub, toDecimalString, toJSON } from "../../../domain/money";
import type { ReconciliationRule } from "../rule";

export const partialSettlement: ReconciliationRule = {
  id: "partial_settlement",
  name: "Partial settlement",
  description: "The recipient was credited less than the payout instruction.",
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
    if (diff.amount <= 0n) return [];
    return [
      {
        key: "credit",
        title: "Recipient credited less than instructed",
        severity: "high",
        expected: `${toDecimalString(fromJSON(instructed))} ${instructed.currency} credited`,
        observed: `${toDecimalString(fromJSON(credited))} ${credited.currency} credited`,
        difference: `${toDecimalString(diff)} ${diff.currency} short`,
        differenceAmount: toJSON(diff),
        sourceRecordIds: payment.events.filter((e) => !e.duplicateOf && (e.stage === "payout_instruction" || e.stage === "recipient_credit")).map((e) => e.eventId),
        explanation: "Credited amount is compared with the payout instruction amount in the same currency.",
      },
    ];
  },
};
