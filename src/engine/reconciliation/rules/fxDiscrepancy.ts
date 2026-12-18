import { bpsDifference, convert, fromJSON, sub, toDecimalString, toJSON, withinBps } from "../../../domain/money";
import type { ReconciliationRule } from "../rule";

export const fxDiscrepancy: ReconciliationRule = {
  id: "fx_discrepancy",
  name: "FX discrepancy",
  description: "The converted amount differs from source amount × applied rate by more than the configured tolerance.",
  determinism: "threshold",
  procedure: [
    "Recompute the conversion from the rate in evidence (shown with rounding).",
    "Check whether the provider applied a different rate than it reported, or deducted a spread.",
    "If the spread is contractual, record it as a fee; otherwise raise a rate dispute with the provider.",
  ],
  evaluate({ payment, config }) {
    const leg = payment.legs.find((l) => l.stage === "fx_conversion");
    if (!leg?.amount || !leg.counterAmount || !leg.fxRate) return [];
    const src = fromJSON(leg.amount);
    const observed = fromJSON(leg.counterAmount);
    const conv = convert(src, observed.currency, leg.fxRate);
    if (withinBps(conv.result, observed, config.fxToleranceBps)) return [];
    const diff = sub(observed, conv.result);
    return [
      {
        key: "fx",
        title: `FX result off by ${bpsDifference(conv.result, observed)} bps`,
        severity: withinBps(conv.result, observed, 200) ? "medium" : "high",
        expected: `${toDecimalString(conv.result)} ${conv.result.currency} (= ${toDecimalString(src)} ${src.currency} × ${conv.rate}, half-even)`,
        observed: `${toDecimalString(observed)} ${observed.currency}`,
        difference: `${toDecimalString(diff)} ${diff.currency} (${bpsDifference(conv.result, observed)} bps; tolerance ${config.fxToleranceBps} bps)`,
        differenceAmount: toJSON(diff),
        sourceRecordIds: leg.attempts.flatMap((a) => a.eventIds),
        explanation: "Expected amount is computed exactly from the reported rate with integer arithmetic and half-even rounding to the target currency's minor unit.",
      },
    ];
  },
};
