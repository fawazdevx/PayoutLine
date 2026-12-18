import { fromJSON, toDecimalString } from "../../../domain/money";
import type { ReconciliationRule } from "../rule";

export const reversedPayment: ReconciliationRule = {
  id: "reversed_payment",
  name: "Reversed payment",
  description: "A payment was reversed or returned; the reversal must be matched by ledger and customer-facing records.",
  determinism: "deterministic",
  procedure: [
    "Confirm the reversal reason with the provider (return code in evidence).",
    "Check that a ledger reversal entry exists and the customer balance was restored.",
    "If the payment had settled, confirm whether funds actually came back before releasing them.",
  ],
  evaluate({ payment }) {
    if (payment.state !== "reversed" && payment.state !== "returned") return [];
    const evs = payment.events.filter((e) => !e.duplicateOf && (e.stage === "reversal" || e.stage === "return" || e.status === "reversed" || e.status === "returned"));
    const amt = evs.find((e) => e.amount)?.amount;
    const afterSettlement = payment.flags.some((f) => f.code === "reversal_after_settlement");
    return [
      {
        key: payment.state,
        title: afterSettlement ? "Reversal after settlement" : `Payment ${payment.state}`,
        severity: afterSettlement ? "high" : "medium",
        expected: "Settled payment stays settled, or reversal is matched in the ledger",
        observed: `${payment.state}${amt ? ` for ${toDecimalString(fromJSON(amt))} ${amt.currency}` : ""} at ${evs[0]?.occurredAt ?? "unknown time"}`,
        sourceRecordIds: evs.map((e) => e.eventId),
        explanation: payment.stateReason,
      },
    ];
  },
};
