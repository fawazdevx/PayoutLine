import { fromJSON, sub, toDecimalString, toJSON, type MoneyJSON } from "../../../domain/money";
import type { Stage } from "../../../domain/types";
import type { FindingDraft, ReconciliationRule } from "../rule";

/** Pairs of stages whose amounts must agree when they are in the same currency. */
const PAIRS: Array<[Stage, "amount" | "counterAmount", Stage, "amount"]> = [
  ["funding", "amount", "authorization", "amount"],
  ["authorization", "amount", "ledger_reservation", "amount"],
  ["fx_conversion", "counterAmount", "payout_instruction", "amount"],
  ["payout_instruction", "amount", "recipient_institution", "amount"],
];

export const amountMismatch: ReconciliationRule = {
  id: "amount_mismatch",
  name: "Incorrect payment amount",
  description: "Two stages that must carry the same amount (same currency) disagree.",
  determinism: "deterministic",
  procedure: [
    "Compare the two source records in evidence and identify which system changed the amount.",
    "Check for an unrecorded fee deduction or a manual amendment.",
    "Correct the downstream record or raise an adjustment; do not net it silently.",
  ],
  evaluate({ payment }) {
    const out: FindingDraft[] = [];
    for (const [sa, fa, sb, fb] of PAIRS) {
      const a = payment.legs.find((l) => l.stage === sa);
      const b = payment.legs.find((l) => l.stage === sb);
      const ma: MoneyJSON | undefined = a?.[fa];
      const mb: MoneyJSON | undefined = b?.[fb];
      if (!ma || !mb || ma.currency !== mb.currency || ma.amount === mb.amount) continue;
      const diff = sub(fromJSON(mb), fromJSON(ma));
      out.push({
        key: `${sa}->${sb}`,
        title: `${sb.replace(/_/g, " ")} amount differs from ${sa.replace(/_/g, " ")}`,
        severity: "high",
        expected: `${toDecimalString(fromJSON(ma))} ${ma.currency} (${sa} ${fa})`,
        observed: `${toDecimalString(fromJSON(mb))} ${mb.currency} (${sb})`,
        difference: `${toDecimalString(diff)} ${diff.currency}`,
        differenceAmount: toJSON(diff),
        sourceRecordIds: payment.events.filter((e) => !e.duplicateOf && (e.stage === sa || e.stage === sb)).map((e) => e.eventId),
        explanation: `${sa} and ${sb} are expected to carry the same ${ma.currency} amount on route ${payment.route}.`,
      });
    }
    return out;
  },
};
