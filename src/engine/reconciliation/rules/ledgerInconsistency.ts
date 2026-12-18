import { money, toDecimalString, toJSON } from "../../../domain/money";
import type { FindingDraft, ReconciliationRule } from "../rule";

export const ledgerInconsistency: ReconciliationRule = {
  id: "ledger_inconsistency",
  name: "Ledger inconsistency",
  description: "Ledger entries for the payment do not balance, or do not match what the payment's events show.",
  determinism: "deterministic",
  procedure: [
    "List the payment's ledger entries (evidence) and identify the unbalanced or missing posting.",
    "Check the ledger service logs for a failed or partial posting at the timestamps shown.",
    "Post a correcting entry through the ledger's normal adjustment process; never edit entries in place.",
  ],
  evaluate({ payment, ledger, ledgerAvailable }) {
    if (!ledgerAvailable) return [];
    const out: FindingDraft[] = [];
    const reservation = payment.legs.find((l) => l.stage === "ledger_reservation");
    if (ledger.length === 0) {
      if (reservation?.state === "succeeded") {
        out.push({
          key: "no_entries",
          title: "Reservation event has no ledger entries",
          severity: "high",
          expected: "Ledger entries for a payment whose ledger reservation succeeded",
          observed: "No ledger entries reference this payment",
          sourceRecordIds: reservation.attempts.flatMap((a) => a.eventIds),
          explanation: "The event stream says the ledger reserved funds, but the ledger itself has no record.",
        });
      }
      return out;
    }
    const currencies = [...new Set(ledger.map((l) => l.amount.currency))].sort();
    for (const c of currencies) {
      const rows = ledger.filter((l) => l.amount.currency === c);
      const debit = rows.filter((l) => l.direction === "debit").reduce((a, l) => a + BigInt(l.amount.amount), 0n);
      const credit = rows.filter((l) => l.direction === "credit").reduce((a, l) => a + BigInt(l.amount.amount), 0n);
      if (debit !== credit) {
        const diff = money(credit - debit, c);
        out.push({
          key: `balance:${c}`,
          title: `${c} ledger postings do not balance`,
          severity: "high",
          expected: `Debits equal credits in ${c}`,
          observed: `Debits ${toDecimalString(money(debit, c))}, credits ${toDecimalString(money(credit, c))} ${c}`,
          difference: `${toDecimalString(diff)} ${c}`,
          differenceAmount: toJSON(diff),
          sourceRecordIds: rows.map((l) => l.id),
          explanation: "Double-entry postings for one payment must net to zero per currency.",
        });
      }
    }
    if ((payment.state === "reversed" || payment.state === "returned") && !ledger.some((l) => l.entryType === "reversal" || l.entryType === "release")) {
      out.push({
        key: "missing_reversal",
        title: "Reversal not reflected in the ledger",
        severity: "high",
        expected: "A reversal or release entry after the payment was reversed",
        observed: "No reversal or release entry",
        sourceRecordIds: ledger.map((l) => l.id),
        explanation: "The event stream records a reversal, but the ledger still shows the payment as paid out.",
      });
    }
    return out;
  },
};
