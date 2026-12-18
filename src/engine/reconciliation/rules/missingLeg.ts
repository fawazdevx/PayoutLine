import { STAGE_LABEL } from "../../../domain/types";
import type { ReconciliationRule } from "../rule";

export const missingLeg: ReconciliationRule = {
  id: "missing_leg",
  name: "Missing payment leg",
  description: "An expected stage of the route has no event although later stages were recorded.",
  determinism: "deterministic",
  procedure: [
    "Check the source system for the missing stage's record using the payment's references.",
    "Confirm whether the stage ran but its event was not delivered (webhook backlog) or the stage was skipped.",
    "If skipped, verify the money movement it guards (e.g. ledger reservation) happened another way.",
  ],
  evaluate({ payment }) {
    return payment.flags
      .filter((f) => f.code === "missing_stage" && f.stage)
      .map((f) => ({
        key: f.stage as string,
        title: `${STAGE_LABEL[f.stage as keyof typeof STAGE_LABEL]} missing`,
        severity: f.stage === "ledger_reservation" || f.stage === "funding" ? "high" : "medium",
        expected: `A ${f.stage} event on route ${payment.route}`,
        observed: "No event for this stage; later stages were recorded",
        sourceRecordIds: payment.events.filter((e) => !e.duplicateOf).map((e) => e.eventId),
        explanation: f.message,
      }));
  },
};
