import { add, fromJSON, money, toDecimalString, toJSON } from "../../../domain/money";
import type { Stage } from "../../../domain/types";
import type { FindingDraft, ReconciliationRule } from "../rule";

const SETTLEMENT_STAGES: Stage[] = ["stablecoin_settlement", "payout_instruction", "recipient_credit"];

export const duplicateSettlement: ReconciliationRule = {
  id: "duplicate_settlement",
  name: "Duplicate settlement",
  description: "Money appears to have settled more than once: two successful settlement attempts with different references, or two settlement credits in the ledger.",
  determinism: "deterministic",
  procedure: [
    "Freeze further retries for this payment.",
    "Confirm both settlements on the provider dashboard or chain explorer using the references in evidence.",
    "If both are real, open a recovery case with the provider or recipient; record the recovered amount.",
    "Check the retry logic that issued the second settlement.",
  ],
  evaluate({ payment, ledger, ledgerAvailable }) {
    const out: FindingDraft[] = [];
    for (const stage of SETTLEMENT_STAGES) {
      const leg = payment.legs.find((l) => l.stage === stage);
      const ok = leg?.attempts.filter((a) => a.state === "succeeded") ?? [];
      if (ok.length < 2) continue;
      const evs = ok.flatMap((a) => a.eventIds);
      const amounts = ok.map((a) => payment.events.find((e) => a.eventIds.includes(e.eventId) && e.status === "succeeded" && e.amount)?.amount).filter((m) => m !== undefined);
      // Every success after the first is money that may have left twice; sum them in the first one's currency.
      const first = amounts[0];
      const extra = amounts.slice(1).filter((m) => m.currency === first?.currency);
      const dupAmount = extra.length ? toJSON(extra.map((m) => fromJSON(m)).reduce((a, b) => add(a, b))) : undefined;
      out.push({
        key: `stage:${stage}`,
        title: `${ok.length} successful ${stage.replace(/_/g, " ")} attempts`,
        severity: "critical",
        expected: "Exactly one successful settlement",
        observed: `${ok.length} successful attempts with references ${ok.map((a) => a.providerRef ?? "n/a").join(", ")}`,
        difference: dupAmount ? `${toDecimalString(fromJSON(dupAmount))} ${dupAmount.currency} potentially settled more than once (${ok.length} settlements)` : `${ok.length - 1} extra settlement(s)`,
        differenceAmount: dupAmount,
        sourceRecordIds: evs,
        explanation:
          "Two attempts of the same settlement stage both reported success with different provider references or transaction hashes. Duplicate deliveries of one event are excluded before this check, so these are distinct settlements.",
      });
    }
    if (ledgerAvailable) {
      const settlements = ledger.filter((l) => (l.entryType === "settlement" || l.entryType === "payout") && l.direction === "credit");
      const byKey = new Map<string, typeof settlements>();
      for (const l of settlements) {
        const k = `${l.account}|${l.amount.currency}|${l.amount.amount}`;
        byKey.set(k, [...(byKey.get(k) ?? []), l]);
      }
      for (const [k, list] of [...byKey.entries()].sort()) {
        if (list.length < 2) continue;
        const first = list[0];
        if (!first) continue;
        const unit = fromJSON(first.amount);
        const extra = money(unit.amount * BigInt(list.length - 1), unit.currency);
        out.push({
          key: `ledger:${k}`,
          title: `${list.length} identical settlement credits in the ledger`,
          severity: "critical",
          expected: "One settlement credit per payment and account",
          observed: `${list.length} credits of ${toDecimalString(fromJSON(first.amount))} ${first.amount.currency} to ${first.account}`,
          difference: `${toDecimalString(extra)} ${extra.currency} credited beyond the first`,
          differenceAmount: toJSON(extra),
          sourceRecordIds: list.map((l) => l.id),
          explanation: "The ledger holds more than one settlement credit with the same account and amount for this payment.",
        });
      }
    }
    return out;
  },
};
