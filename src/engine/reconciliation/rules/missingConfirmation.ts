import type { ReconciliationRule } from "../rule";

export const missingConfirmation: ReconciliationRule = {
  id: "missing_confirmation",
  name: "Missing confirmation",
  description: "A provider reported success, but no downstream confirmation arrived within the confirmation window.",
  determinism: "threshold",
  procedure: [
    "Query the provider's status API for the provider reference in evidence.",
    "Check the webhook consumer for undelivered or failed confirmation events.",
    "If the recipient was not credited, escalate to the provider with the reference and timestamps.",
    "Do not re-send the payout until the original is confirmed failed (avoids duplicate settlement).",
  ],
  evaluate({ payment, config }) {
    if (payment.state !== "unverified") return [];
    const flag = payment.flags.find((f) => f.code === "success_without_downstream");
    return [
      {
        key: flag?.stage ?? "final",
        title: "Recipient credit not confirmed",
        severity: "high",
        expected: `Recipient credit confirmation within ${config.confirmationWindowMinutes} minutes of ${flag?.stage ?? "provider"} success`,
        observed: payment.stateReason,
        sourceRecordIds: flag?.eventIds ?? [],
        explanation: "The provider's success report is treated as unverified until independent downstream evidence exists.",
      },
    ];
  },
};
