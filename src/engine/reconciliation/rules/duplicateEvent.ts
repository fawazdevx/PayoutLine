import type { ReconciliationRule } from "../rule";

export const duplicateEvent: ReconciliationRule = {
  id: "duplicate_event",
  name: "Duplicate event delivery",
  description: "The same event (stage, status, reference and amount) was delivered more than once under different event ids.",
  determinism: "deterministic",
  procedure: [
    "Confirm the duplicates share the provider reference and amount (shown in evidence).",
    "Check the webhook consumer's idempotency key handling for this provider.",
    "No financial action is needed if no duplicate settlement finding exists for this payment.",
  ],
  evaluate({ payment }) {
    const dups = payment.events.filter((e) => e.duplicateOf);
    if (dups.length === 0) return [];
    const byOriginal = new Map<string, string[]>();
    for (const d of dups) byOriginal.set(d.duplicateOf as string, [...(byOriginal.get(d.duplicateOf as string) ?? []), d.eventId]);
    return [...byOriginal.entries()].sort().map(([orig, copies]) => {
      const o = payment.events.find((e) => e.eventId === orig);
      return {
        key: orig,
        title: `Duplicate ${o?.stage ?? "event"} delivery`,
        severity: "low" as const,
        expected: "One delivery per event",
        observed: `${copies.length + 1} deliveries of ${o?.stage} ${o?.status}`,
        difference: `${copies.length} extra deliver${copies.length === 1 ? "y" : "ies"} (excluded from state and amounts)`,
        sourceRecordIds: [orig, ...copies],
        explanation: "Duplicates were detected by matching stage, status, provider reference, amount and attempt within the duplicate window.",
      };
    });
  },
};
