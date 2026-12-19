import { fromJSON, MoneyBag, type MoneyJSON } from "../domain/money";
import { MAIN_STAGES, type MainStage, type Payment, type PaymentState, PROBLEM_STATES } from "../domain/types";

export interface RailStage {
  stage: MainStage;
  /** Payments with any recorded leg at this stage. */
  reached: number;
  /** Problem payments whose furthest recorded stage is this one. */
  stopped: number;
  /** Original amounts of the stopped payments, per currency, never summed across currencies. */
  stoppedAmounts: Array<MoneyJSON & { count: number }>;
  /** Up to `sampleSize` stopped payments, most recent activity first. */
  sample: Array<{ id: string; state: PaymentState; provider: string; corridor?: string; amount?: MoneyJSON; lastEventAt: string }>;
}

/** The furthest main stage a payment has any recorded leg at; funding when it has none. */
export function stoppedStage(p: Payment): MainStage {
  let at: MainStage = MAIN_STAGES[0];
  for (const stage of MAIN_STAGES) if (p.legs.some((l) => l.stage === stage && l.state !== "missing")) at = stage;
  return at;
}

/**
 * Where money stops along the main lifecycle: each problem payment is placed
 * once, at the furthest main stage it reached (reversals and returns included).
 */
export function lifecycleRail(payments: Payment[], sampleSize = 25): RailStage[] {
  return MAIN_STAGES.map((stage) => {
    const reached = payments.filter((p) => p.legs.some((l) => l.stage === stage && l.state !== "missing")).length;
    const stoppedHere = payments.filter((p) => PROBLEM_STATES.has(p.state) && stoppedStage(p) === stage).sort((a, b) => (a.lastEventAt < b.lastEventAt ? 1 : -1));
    const bag = new MoneyBag();
    for (const p of stoppedHere) if (p.originalAmount) bag.add(fromJSON(p.originalAmount));
    return {
      stage,
      reached,
      stopped: stoppedHere.length,
      stoppedAmounts: bag.toJSON(),
      sample: stoppedHere.slice(0, sampleSize).map((p) => ({
        id: p.id,
        state: p.state,
        provider: p.provider,
        ...(p.corridor ? { corridor: p.corridor } : {}),
        ...(p.originalAmount ? { amount: p.originalAmount } : {}),
        lastEventAt: p.lastEventAt,
      })),
    };
  });
}
