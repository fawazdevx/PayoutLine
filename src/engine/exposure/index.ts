import { fromJSON, type MoneyJSON, money, sub, toDecimalString } from "../../domain/money";
import type { Exposure, ExposureCategory, ExposureLine, Payment, ReconciliationFinding } from "../../domain/types";

export const EXPOSURE_LABEL: Record<ExposureCategory, string> = {
  confirmed_failed: "Confirmed failed value",
  unresolved: "Unresolved value",
  potential_duplicate: "Potential duplicate value",
  pending_payout: "Pending payout value",
  returned: "Returned value",
  reversed: "Reversed value",
  unverified_settlement: "Unverified settlement value",
};

/** Principal categories: each payment lands in at most one. potential_duplicate is additive (a different sum of money). */
const PRINCIPAL: ExposureCategory[] = ["confirmed_failed", "unresolved", "pending_payout", "returned", "reversed", "unverified_settlement"];

interface Assigned {
  category: ExposureCategory;
  amount: MoneyJSON;
  basis: string;
}

function principalOf(p: Payment): Assigned | undefined {
  const at = (m: MoneyJSON | undefined, basis: string, category: ExposureCategory): Assigned | undefined => (m ? { category, amount: m, basis } : undefined);
  switch (p.state) {
    case "failed":
      return at(p.originalAmount, "original amount (did not move)", "confirmed_failed");
    case "stuck":
      return at(p.currentAmount, `amount at furthest verified stage (${p.lastVerifiedEvent?.stage ?? "none"})`, "unresolved");
    case "unverified":
      return at(p.currentAmount, `amount reported settled at ${p.lastVerifiedEvent?.stage ?? "unknown stage"}`, "unverified_settlement");
    case "reversed": {
      const r = p.events.find((e) => !e.duplicateOf && (e.stage === "reversal" || e.status === "reversed") && e.amount)?.amount;
      return at(r ?? p.currentAmount, r ? "reversal amount" : "amount at furthest verified stage", "reversed");
    }
    case "returned": {
      const r = p.events.find((e) => !e.duplicateOf && (e.stage === "return" || e.status === "returned") && e.amount)?.amount;
      return at(r ?? p.currentAmount, r ? "return amount" : "amount at furthest verified stage", "returned");
    }
    case "partially_completed": {
      const instructed = p.legs.find((l) => l.stage === "payout_instruction")?.amount;
      const credited = p.creditedAmount;
      if (instructed && credited && instructed.currency === credited.currency) {
        const short = sub(fromJSON(instructed), fromJSON(credited));
        return { category: "unresolved", amount: { amount: short.amount.toString(), currency: short.currency }, basis: "shortfall: instructed minus credited" };
      }
      return at(p.currentAmount, "amount at furthest verified stage", "unresolved");
    }
    case "in_flight": {
      const payout = p.legs.find((l) => l.stage === "payout_instruction");
      if (payout && payout.state === "pending") return at(payout.amount ?? p.currentAmount, "payout instruction amount, awaiting completion", "pending_payout");
      return undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Splits financial exposure into categories per currency. Each payment is
 * counted in exactly one principal category; potential duplicates are a
 * separate sum (the extra settlement), listed apart and never added to the
 * principal. Every number comes with a trace line naming its basis.
 */
export function computeExposure(payments: Payment[], findings: ReconciliationFinding[] = []): Exposure {
  const totals = new Map<string, { amount: bigint; ids: string[] }>();
  const assignment: Record<string, ExposureCategory> = {};
  const trace: string[] = [];
  const bump = (category: ExposureCategory, m: MoneyJSON, id: string) => {
    const k = `${category}|${m.currency}`;
    const cur = totals.get(k) ?? { amount: 0n, ids: [] };
    cur.amount += BigInt(m.amount);
    cur.ids.push(id);
    totals.set(k, cur);
  };

  for (const p of [...payments].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const a = principalOf(p);
    if (!a) continue;
    assignment[p.id] = a.category;
    bump(a.category, a.amount, p.id);
    trace.push(`${p.id}: ${p.state} → ${a.category} ${toDecimalString(fromJSON(a.amount))} ${a.amount.currency} (${a.basis})`);
  }

  const ids = new Set(payments.map((p) => p.id));
  const dupSeen = new Set<string>();
  for (const f of findings) {
    if (f.ruleId !== "duplicate_settlement" || !f.differenceAmount || !ids.has(f.paymentId)) continue;
    // One duplicate figure per payment: stage evidence and ledger evidence may describe the same extra settlement.
    if (dupSeen.has(f.paymentId)) continue;
    dupSeen.add(f.paymentId);
    bump("potential_duplicate", f.differenceAmount, f.paymentId);
    trace.push(
      `${f.paymentId}: duplicate settlement evidence → potential_duplicate ${toDecimalString(fromJSON(f.differenceAmount))} ${f.differenceAmount.currency} (finding ${f.id}; separate from the payment's principal)`,
    );
  }

  const lines: ExposureLine[] = [...totals.entries()]
    .map(([k, v]) => {
      const [category, currency] = k.split("|") as [ExposureCategory, string];
      return { category, currency, amount: money(v.amount, currency).amount.toString(), count: v.ids.length, paymentIds: v.ids };
    })
    .sort((x, y) => {
      const c = [...PRINCIPAL, "potential_duplicate"].indexOf(x.category) - [...PRINCIPAL, "potential_duplicate"].indexOf(y.category);
      return c !== 0 ? c : x.currency < y.currency ? -1 : 1;
    });
  return { lines, trace, assignment };
}

/** Per-currency total of one category; never sums across currencies. */
export function categoryTotals(exposure: Exposure, category: ExposureCategory): MoneyJSON[] {
  return exposure.lines.filter((l) => l.category === category).map((l) => ({ amount: l.amount, currency: l.currency }));
}
