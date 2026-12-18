import { fromJSON, money, percentageOf, sub, toDecimalString, toJSON } from "../../../domain/money";
import type { FindingDraft, ReconciliationRule } from "../rule";

export const feeDiscrepancy: ReconciliationRule = {
  id: "fee_discrepancy",
  name: "Fee discrepancy",
  description: "A charged fee differs from the provider's configured fee schedule, or event fees disagree with ledger fee entries.",
  determinism: "threshold",
  procedure: [
    "Confirm the fee schedule configured for this provider in Settings is current.",
    "Compare the provider invoice line for this payment with the fee in evidence.",
    "Raise a billing dispute or update the schedule.",
  ],
  evaluate({ payment, config, ledger, ledgerAvailable }) {
    const out: FindingDraft[] = [];
    const schedule = config.feeSchedules[payment.provider];
    if (schedule) {
      for (const leg of payment.legs) {
        if (!leg.fee || !leg.amount || leg.fee.currency !== leg.amount.currency) continue;
        const base = fromJSON(leg.amount);
        const expected = money(percentageOf(base, schedule.bps).amount + BigInt(schedule.fixedMinor), base.currency);
        const observed = fromJSON(leg.fee);
        const diff = sub(observed, expected);
        const absDiff = diff.amount < 0n ? -diff.amount : diff.amount;
        if (absDiff <= BigInt(config.feeToleranceMinor)) continue;
        out.push({
          key: `schedule:${leg.stage}`,
          title: `${leg.stage.replace(/_/g, " ")} fee differs from schedule`,
          severity: diff.amount > 0n ? "medium" : "low",
          expected: `${toDecimalString(expected)} ${expected.currency} (${schedule.bps} bps + ${schedule.fixedMinor} minor units)`,
          observed: `${toDecimalString(observed)} ${observed.currency}`,
          difference: `${toDecimalString(diff)} ${diff.currency}`,
          differenceAmount: toJSON(diff),
          sourceRecordIds: leg.attempts.flatMap((a) => a.eventIds),
          explanation: `Fee schedule for ${payment.provider} applied to the ${leg.stage} amount with half-even rounding.`,
        });
      }
    }
    if (ledgerAvailable) {
      const eventFees = payment.legs.filter((l) => l.fee).map((l) => l.fee as NonNullable<typeof l.fee>);
      const ledgerFees = ledger.filter((l) => l.entryType === "fee" && l.direction === "debit");
      const currencies = new Set([...eventFees.map((f) => f.currency), ...ledgerFees.map((l) => l.amount.currency)]);
      for (const c of [...currencies].sort()) {
        if (eventFees.length === 0 || ledgerFees.length === 0) continue;
        const ev = eventFees.filter((f) => f.currency === c).reduce((a, f) => a + BigInt(f.amount), 0n);
        const led = ledgerFees.filter((l) => l.amount.currency === c).reduce((a, l) => a + BigInt(l.amount.amount), 0n);
        if (ev === led) continue;
        const diff = money(led - ev, c);
        out.push({
          key: `ledger:${c}`,
          title: "Ledger fee entries differ from provider-reported fees",
          severity: "medium",
          expected: `${toDecimalString(money(ev, c))} ${c} (sum of event fees)`,
          observed: `${toDecimalString(money(led, c))} ${c} (sum of ledger fee debits)`,
          difference: `${toDecimalString(diff)} ${c}`,
          differenceAmount: toJSON(diff),
          sourceRecordIds: [...ledgerFees.map((l) => l.id), ...payment.events.filter((e) => e.fee && !e.duplicateOf).map((e) => e.eventId)],
          explanation: "Fees reported on provider events should equal fee debits posted to the ledger.",
        });
      }
    }
    return out;
  },
};
