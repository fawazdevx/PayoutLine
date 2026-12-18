import { minutesBetween } from "../../../domain/time";
import type { ReconciliationRule } from "../rule";

export const staleState: ReconciliationRule = {
  id: "stale_state",
  name: "Stale processing state",
  description: "The payment has made no progress for longer than the staleness threshold.",
  determinism: "threshold",
  procedure: [
    "Check whether other payments on the same provider, endpoint or processor are stuck (see the incident cohort).",
    "Query the provider for the payment's current status using its reference.",
    "Check the processing service's queue and recent deployments.",
  ],
  evaluate({ payment, config, asOf }) {
    if (payment.state !== "stuck") return [];
    const idle = minutesBetween(payment.lastEventAt, asOf);
    const last = payment.events.filter((e) => !e.duplicateOf).at(-1);
    return [
      {
        key: "stale",
        title: `No progress for ${idle} minutes`,
        severity: idle >= config.staleAfterMinutes * 4 ? "critical" : "high",
        expected: `Progress within ${config.staleAfterMinutes} minutes`,
        observed: `Last event ${last?.stage} ${last?.status} at ${payment.lastEventAt}`,
        difference: `${idle - config.staleAfterMinutes} minutes past threshold`,
        sourceRecordIds: last ? [last.eventId] : [],
        explanation: payment.stateReason,
      },
    ];
  },
};
