import type { ReconciliationRule } from "../rule";

export const unexpectedTransition: ReconciliationRule = {
  id: "unexpected_transition",
  name: "Unexpected state transition",
  description: "A stage moved between statuses that its state machine does not allow within one attempt (e.g. succeeded → pending).",
  determinism: "deterministic",
  procedure: [
    "Check whether the provider re-used a reference for a retry without signalling a new attempt.",
    "Check the webhook consumer for status regressions caused by late deliveries.",
    "Treat the latest status as unconfirmed until the provider's status API agrees.",
  ],
  evaluate({ payment }) {
    return payment.flags
      .filter((f) => f.code === "unexpected_transition")
      .map((f) => ({
        key: f.eventIds.join("|"),
        title: `Status regression in ${f.stage?.replace(/_/g, " ")}`,
        severity: "medium" as const,
        expected: "initiated → pending → succeeded|failed; succeeded → reversed|returned",
        observed: f.message,
        sourceRecordIds: f.eventIds,
        explanation: "Transitions are checked per attempt; a new attempt (new reference or explicit attempt number) may restart the sequence.",
      }));
  },
};
