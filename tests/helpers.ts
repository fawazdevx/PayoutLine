import { deterministicId } from "../src/domain/ids";
import type { CanonicalEvent, EventStatus, Stage } from "../src/domain/types";

let seq = 0;

export interface EvOpts {
  ws?: string;
  id?: string;
  stage: Stage;
  status: EventStatus;
  at: string;
  ingestedAt?: string;
  paymentId?: string;
  e2e?: string;
  providerRef?: string;
  txHash?: string;
  provider?: string;
  amount?: [string, string];
  counter?: [string, string];
  fee?: [string, string];
  fxRate?: string;
  attempt?: number;
  errorCode?: string;
  route?: string;
  attrs?: CanonicalEvent["attributes"];
  description?: string;
  demo?: boolean;
}

export function ev(o: EvOpts): CanonicalEvent {
  seq++;
  const ws = o.ws ?? "ws1";
  const sourceEventId = o.id ?? `src-${seq}`;
  const id = deterministicId("evt", ws, "test", sourceEventId);
  return {
    id,
    workspaceId: ws,
    rawEventId: `raw_${id}`,
    normalizationVersion: 1,
    source: "test",
    provider: o.provider ?? "ProviderA",
    sourceEventId,
    refs: {
      paymentId: o.paymentId,
      endToEndRef: o.e2e,
      providerRef: o.providerRef,
      txHash: o.txHash,
    },
    stage: o.stage,
    status: o.status,
    amount: o.amount ? { amount: o.amount[0], currency: o.amount[1] } : undefined,
    counterAmount: o.counter ? { amount: o.counter[0], currency: o.counter[1] } : undefined,
    fee: o.fee ? { amount: o.fee[0], currency: o.fee[1] } : undefined,
    fxRate: o.fxRate,
    occurredAt: o.at,
    ingestedAt: o.ingestedAt ?? o.at,
    attempt: o.attempt,
    errorCode: o.errorCode,
    attributes: { route: o.route ?? "fiat_payout", ...(o.attrs ?? {}) },
    description: o.description,
    integrity: { rawSha256: "r".repeat(64), canonicalSha256: "c".repeat(64) },
    demo: o.demo ?? false,
  };
}

export const T = (hhmm: string, day = "2026-12-01") => `${day}T${hhmm}:00.000Z`;

/** A healthy fiat payout: USD 100.00 → NGN at 1500, fully credited. */
export function healthyPayout(pid: string, base = "10:00", ws = "ws1"): CanonicalEvent[] {
  const [h, m] = base.split(":").map(Number) as [number, number];
  const t = (plus: number) => {
    const d = new Date(Date.UTC(2026, 11, 1, h, m + plus));
    return d.toISOString();
  };
  return [
    ev({ ws, paymentId: pid, stage: "funding", status: "succeeded", at: t(0), amount: ["10000", "USD"] }),
    ev({ ws, paymentId: pid, stage: "authorization", status: "succeeded", at: t(1), amount: ["10000", "USD"] }),
    ev({ ws, paymentId: pid, stage: "ledger_reservation", status: "succeeded", at: t(2), amount: ["10000", "USD"] }),
    ev({ ws, paymentId: pid, stage: "fx_conversion", status: "succeeded", at: t(3), amount: ["10000", "USD"], counter: ["15000000", "NGN"], fxRate: "1500" }),
    ev({ ws, paymentId: pid, providerRef: `PA-${pid}`, stage: "payout_instruction", status: "pending", at: t(4), amount: ["15000000", "NGN"] }),
    ev({ ws, paymentId: pid, providerRef: `PA-${pid}`, stage: "payout_instruction", status: "succeeded", at: t(5), amount: ["15000000", "NGN"] }),
    ev({ ws, providerRef: `PA-${pid}`, stage: "recipient_institution", status: "succeeded", at: t(6), amount: ["15000000", "NGN"] }),
    ev({ ws, providerRef: `PA-${pid}`, stage: "recipient_credit", status: "succeeded", at: t(7), amount: ["15000000", "NGN"] }),
  ];
}
