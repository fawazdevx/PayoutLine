import { cmp, fromJSON, type MoneyJSON } from "../../domain/money";
import { minutesBetween } from "../../domain/time";
import {
  type CanonicalEvent,
  DEFAULT_ROUTE,
  type EventAttributes,
  type EventStatus,
  type LegAttempt,
  type LegState,
  MAIN_STAGES,
  type MainStage,
  type Payment,
  type PaymentLeg,
  type PaymentState,
  ROUTES,
  type SpineEvent,
  type SpineFlag,
  type Stage,
  stageIndex,
} from "../../domain/types";

export interface SpineConfig {
  staleAfterMinutes: number;
  confirmationWindowMinutes: number;
  duplicateWindowMinutes: number;
}

export const DEFAULT_SPINE_CONFIG: SpineConfig = {
  staleAfterMinutes: 60,
  confirmationWindowMinutes: 30,
  duplicateWindowMinutes: 15,
};

const STATUS_RANK: Record<EventStatus, number> = {
  initiated: 0,
  pending: 1,
  succeeded: 2,
  failed: 2,
  reversed: 3,
  returned: 3,
};

/** Stages where a provider reports success that should be confirmed downstream. */
const PROVIDER_SUCCESS_STAGES: ReadonlySet<Stage> = new Set(["stablecoin_settlement", "payout_instruction", "recipient_institution"]);

/* ---------------------------------------------------------- union-find -- */

class UnionFind {
  private parent = new Map<string, string>();
  find(x: string): string {
    let p: string | undefined = this.parent.get(x);
    if (p === undefined) {
      this.parent.set(x, x);
      return x;
    }
    while (p !== x) {
      const gp: string = this.parent.get(p) ?? p;
      this.parent.set(x, gp);
      x = p;
      p = gp;
    }
    return x;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    // Deterministic: the lexically smaller root wins, independent of input order.
    if (ra < rb) this.parent.set(rb, ra);
    else this.parent.set(ra, rb);
  }
}

/** Reference keys an event can be joined on. Provider refs are namespaced by provider. */
export function referenceKeys(e: Pick<CanonicalEvent, "refs" | "provider">): string[] {
  const k: string[] = [];
  if (e.refs.paymentId) k.push(`pid:${e.refs.paymentId}`);
  if (e.refs.endToEndRef) k.push(`e2e:${e.refs.endToEndRef}`);
  if (e.refs.providerRef) k.push(`prov:${e.provider.toLowerCase()}:${e.refs.providerRef}`);
  if (e.refs.txHash) k.push(`tx:${e.refs.txHash.toLowerCase()}`);
  if (e.refs.ledgerRef) k.push(`led:${e.refs.ledgerRef}`);
  return k;
}

export function groupEventsIntoPayments(events: CanonicalEvent[]): Map<string, CanonicalEvent[]> {
  const uf = new UnionFind();
  for (const e of events) {
    const keys = referenceKeys(e);
    const first = keys[0];
    if (!first) continue;
    uf.find(first);
    for (const k of keys.slice(1)) uf.union(first, k);
  }
  const groups = new Map<string, CanonicalEvent[]>();
  for (const e of events) {
    const first = referenceKeys(e)[0];
    if (!first) continue;
    const root = uf.find(first);
    const g = groups.get(root);
    if (g) g.push(e);
    else groups.set(root, [e]);
  }
  return groups;
}

/* ------------------------------------------------------------ ordering -- */

export function compareEvents(a: Pick<CanonicalEvent, "occurredAt" | "stage" | "status" | "id">, b: Pick<CanonicalEvent, "occurredAt" | "stage" | "status" | "id">): number {
  if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? -1 : 1;
  const s = stageIndex(a.stage) - stageIndex(b.stage);
  if (s !== 0) return s;
  const r = STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (r !== 0) return r;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function sameMoney(a?: MoneyJSON, b?: MoneyJSON): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.amount === b.amount && a.currency === b.currency;
}

function attemptStateOf(status: EventStatus): LegState {
  switch (status) {
    case "initiated":
    case "pending":
      return "pending";
    default:
      return status;
  }
}

/** Allowed status transitions inside one attempt. */
const ALLOWED: Record<EventStatus, ReadonlySet<EventStatus>> = {
  initiated: new Set(["initiated", "pending", "succeeded", "failed"]),
  pending: new Set(["pending", "succeeded", "failed"]),
  succeeded: new Set(["succeeded", "reversed", "returned"]),
  failed: new Set(["failed"]),
  reversed: new Set(["reversed"]),
  returned: new Set(["returned"]),
};

function mode(values: Array<string | undefined>): string | undefined {
  const counts = new Map<string, number>();
  for (const v of values) if (v !== undefined) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: string | undefined;
  let bestN = 0;
  for (const [v, n] of [...counts.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
    if (n > bestN) {
      best = v;
      bestN = n;
    }
  }
  return best;
}

function uniqSorted(values: Array<string | undefined>): string[] {
  return [...new Set(values.filter((v): v is string => !!v))].sort();
}

/* --------------------------------------------------------- reconstruct -- */

export function reconstructPayment(groupEvents: CanonicalEvent[], asOf: string, config: SpineConfig = DEFAULT_SPINE_CONFIG): Payment {
  const sorted = [...groupEvents].sort(compareEvents);
  const flags: SpineFlag[] = [];
  const workspaceId = sorted[0]?.workspaceId ?? "";

  // Arrival order, by ingestion time then id.
  const arrival = [...sorted].sort((a, b) => (a.ingestedAt !== b.ingestedAt ? (a.ingestedAt < b.ingestedAt ? -1 : 1) : a.id < b.id ? -1 : 1));
  const arrivalIndex = new Map(arrival.map((e, i) => [e.id, i]));

  // Duplicate deliveries: same stage/status/reference/amount within the window, different event ids.
  const duplicateOf = new Map<string, string>();
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (!a || duplicateOf.has(a.id)) continue;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (!b || duplicateOf.has(b.id)) continue;
      if (minutesBetween(a.occurredAt, b.occurredAt) > config.duplicateWindowMinutes) break;
      const sameRef = (a.refs.providerRef ?? "") === (b.refs.providerRef ?? "") && (a.refs.txHash ?? "") === (b.refs.txHash ?? "");
      if (a.stage === b.stage && a.status === b.status && a.provider === b.provider && sameRef && sameMoney(a.amount, b.amount) && (a.attempt ?? 1) === (b.attempt ?? 1)) {
        duplicateOf.set(b.id, a.id);
      }
    }
  }
  const dupIds = [...duplicateOf.keys()];
  if (dupIds.length > 0) {
    flags.push({
      code: "duplicate_delivery",
      message: `${dupIds.length} duplicate deliver${dupIds.length === 1 ? "y" : "ies"} excluded from state and amounts`,
      eventIds: dupIds.sort(),
    });
  }

  const spineEvents: SpineEvent[] = sorted.map((e) => ({
    eventId: e.id,
    rawEventId: e.rawEventId,
    source: e.source,
    provider: e.provider,
    sourceEventId: e.sourceEventId,
    stage: e.stage,
    status: e.status,
    occurredAt: e.occurredAt,
    ingestedAt: e.ingestedAt,
    normalizationVersion: e.normalizationVersion,
    integrity: e.integrity,
    refs: e.refs,
    amount: e.amount,
    counterAmount: e.counterAmount,
    fee: e.fee,
    fxRate: e.fxRate,
    attempt: e.attempt ?? 1,
    errorCode: e.errorCode,
    duplicateOf: duplicateOf.get(e.id),
    arrivalIndex: arrivalIndex.get(e.id) ?? 0,
  }));
  const live = sorted.filter((e) => !duplicateOf.has(e.id));

  // Out-of-order arrival: an event that arrived before one that occurred earlier.
  const outOfOrder: string[] = [];
  let maxArrivalSoFar = -1;
  let maxArrivalId = "";
  for (const e of live) {
    const ai = arrivalIndex.get(e.id) ?? 0;
    if (ai < maxArrivalSoFar) outOfOrder.push(maxArrivalId, e.id);
    if (ai > maxArrivalSoFar) {
      maxArrivalSoFar = ai;
      maxArrivalId = e.id;
    }
  }
  if (outOfOrder.length > 0) {
    flags.push({
      code: "out_of_order_arrival",
      message: "Events arrived in a different order than they occurred; the spine is ordered by occurrence time",
      eventIds: uniqSorted(outOfOrder),
    });
  }

  // Route and expected path.
  const route = mode(live.map((e) => e.attributes.route)) ?? DEFAULT_ROUTE;
  const expectedStages = (ROUTES[route] ?? ROUTES[DEFAULT_ROUTE])?.stages ?? [...MAIN_STAGES];

  // Causal violations: a succeeded later stage that occurred before the first event of an earlier expected stage.
  const firstAt = new Map<Stage, string>();
  for (const e of live) if (!firstAt.has(e.stage)) firstAt.set(e.stage, e.occurredAt);
  for (const e of live) {
    if (e.status !== "succeeded") continue;
    const idx = expectedStages.indexOf(e.stage as MainStage);
    if (idx <= 0) continue;
    for (const earlier of expectedStages.slice(0, idx)) {
      const t = firstAt.get(earlier);
      if (t && t > e.occurredAt) {
        flags.push({
          code: "causal_violation",
          message: `${e.stage} succeeded at ${e.occurredAt}, before the first ${earlier} event at ${t}`,
          eventIds: [e.id],
          stage: e.stage,
        });
        break;
      }
    }
  }

  // Legs with attempts.
  const byStage = new Map<Stage, CanonicalEvent[]>();
  for (const e of live) {
    const list = byStage.get(e.stage);
    if (list) list.push(e);
    else byStage.set(e.stage, [e]);
  }
  const legs: PaymentLeg[] = [];
  const stagesPresent = [...new Set([...expectedStages, ...byStage.keys()])].sort((a, b) => stageIndex(a) - stageIndex(b));
  for (const stage of stagesPresent) {
    const evs = byStage.get(stage) ?? [];
    const expected = (expectedStages as Stage[]).includes(stage);
    if (evs.length === 0) {
      legs.push({ stage, state: "missing", attempts: [], expected });
      continue;
    }
    const attempts: LegAttempt[] = [];
    const explicit = evs.some((e) => e.attempt !== undefined);
    let current: { attempt: number; events: CanonicalEvent[]; providerRef?: string } | undefined;
    for (const e of evs) {
      let newAttempt = false;
      if (!current) newAttempt = true;
      else if (explicit) newAttempt = (e.attempt ?? 1) !== current.attempt;
      else {
        const last = current.events[current.events.length - 1];
        const refChanged = !!e.refs.providerRef && !!current.providerRef && e.refs.providerRef !== current.providerRef;
        const txChanged = !!e.refs.txHash && !!last?.refs.txHash && e.refs.txHash !== last.refs.txHash;
        newAttempt = (last?.status === "failed" && (e.status === "initiated" || e.status === "pending")) || refChanged || txChanged;
      }
      if (newAttempt) {
        if (current) attempts.push(finishAttempt(current));
        current = { attempt: explicit ? (e.attempt ?? 1) : attempts.length + 1, events: [e], providerRef: e.refs.providerRef };
      } else if (current) {
        const prev = current.events[current.events.length - 1];
        if (prev && !ALLOWED[prev.status].has(e.status)) {
          flags.push({
            code: "unexpected_transition",
            message: `${stage}: ${prev.status} → ${e.status} within one attempt`,
            eventIds: [prev.id, e.id],
            stage,
          });
        }
        current.events.push(e);
        current.providerRef ??= e.refs.providerRef;
      }
    }
    if (current) attempts.push(finishAttempt(current));
    if (attempts.length > 1) {
      flags.push({
        code: "multiple_attempts",
        message: `${stage} has ${attempts.length} attempts`,
        eventIds: attempts.flatMap((a) => a.eventIds),
        stage,
      });
    }
    const lastAttempt = attempts[attempts.length - 1];
    const succeededEvs = evs.filter((e) => e.status === "succeeded");
    const amountEv = [...succeededEvs].reverse().find((e) => e.amount) ?? [...evs].reverse().find((e) => e.amount);
    const counterEv = [...succeededEvs].reverse().find((e) => e.counterAmount) ?? [...evs].reverse().find((e) => e.counterAmount);
    const feeEv = [...evs].reverse().find((e) => e.fee);
    const terminal = [...evs].reverse().find((e) => e.status !== "initiated" && e.status !== "pending");
    legs.push({
      stage,
      state: lastAttempt?.state ?? "pending",
      attempts,
      amount: amountEv?.amount,
      counterAmount: counterEv?.counterAmount,
      fxRate: counterEv?.fxRate ?? amountEv?.fxRate,
      fee: feeEv?.fee,
      providerRef: lastAttempt?.providerRef,
      startedAt: evs[0]?.occurredAt,
      completedAt: terminal?.occurredAt,
      expected,
    });
  }

  const legOf = (s: Stage) => legs.find((l) => l.stage === s);

  // Missing stages: expected with no events. Gaps (a later stage has events) are flagged.
  const missingStages = expectedStages.filter((s) => !byStage.has(s));
  const furthestPresent = Math.max(-1, ...expectedStages.map((s, i) => (byStage.has(s) ? i : -1)));
  const gaps = missingStages.filter((s) => expectedStages.indexOf(s) < furthestPresent);
  for (const s of gaps) {
    flags.push({ code: "missing_stage", message: `No ${s} event, although later stages were recorded`, eventIds: [], stage: s });
  }

  // Amounts.
  const fundingLeg = legOf("funding");
  const firstAmount = live.find((e) => e.amount)?.amount;
  const originalAmount = fundingLeg?.amount ?? firstAmount;
  const fx = legOf("fx_conversion");
  const payout = legOf("payout_instruction");
  const credit = legOf("recipient_credit");
  const creditedAmount = credit?.state === "succeeded" ? credit.amount : undefined;
  const destinationCurrency = fx?.counterAmount?.currency ?? payout?.amount?.currency ?? credit?.amount?.currency ?? originalAmount?.currency;

  // Furthest succeeded expected stage.
  let furthestSucceeded = -1;
  expectedStages.forEach((s, i) => {
    if (legOf(s)?.state === "succeeded") furthestSucceeded = i;
  });
  const furthestStage = furthestSucceeded >= 0 ? expectedStages[furthestSucceeded] : undefined;
  const furthestLeg = furthestStage ? legOf(furthestStage) : undefined;
  const currentAmount = furthestLeg ? (furthestLeg.counterAmount ?? furthestLeg.amount) : originalAmount;

  const lastLive = live[live.length - 1];
  const lastEventAt = lastLive?.occurredAt ?? sorted[0]?.occurredAt ?? asOf;
  const firstEventAt = live[0]?.occurredAt ?? lastEventAt;
  const lastVerified = [...live].reverse().find((e) => e.status === "succeeded");
  const finalStage = expectedStages[expectedStages.length - 1] as Stage;

  // State derivation, in precedence order.
  let state: PaymentState;
  let stateReason: string;
  const reversalLeg = legOf("reversal");
  const returnLeg = legOf("return");
  const reversedEvent = live.find((e) => e.status === "reversed" || (e.stage === "reversal" && e.status === "succeeded"));
  const returnedEvent = live.find((e) => e.status === "returned" || (e.stage === "return" && e.status === "succeeded"));
  const finalLeg = legOf(finalStage);
  const failedExpected = expectedStages
    .map((s, i) => ({ s, i, leg: legOf(s) }))
    .filter((x) => x.leg?.state === "failed" && !expectedStages.slice(x.i + 1).some((later) => legOf(later)?.state === "succeeded"));

  if (reversedEvent) {
    state = "reversed";
    stateReason = `Reversal recorded at ${reversedEvent.occurredAt}${reversalLeg ? "" : ` (${reversedEvent.stage} reported status reversed)`}`;
    const settled = live.some(
      (e) => e.status === "succeeded" && (e.stage === "stablecoin_settlement" || e.stage === "payout_instruction" || e.stage === "recipient_credit") && e.occurredAt <= reversedEvent.occurredAt,
    );
    if (settled) {
      flags.push({ code: "reversal_after_settlement", message: "Funds were reversed after settlement evidence was recorded", eventIds: [reversedEvent.id] });
    }
  } else if (returnedEvent) {
    state = "returned";
    stateReason = `Return recorded at ${returnedEvent.occurredAt}${returnLeg ? "" : ` (${returnedEvent.stage} reported status returned)`}`;
  } else if (finalLeg?.state === "succeeded") {
    const instructed = payout?.amount;
    if (creditedAmount && instructed && creditedAmount.currency === instructed.currency && cmp(fromJSON(creditedAmount), fromJSON(instructed)) < 0) {
      state = "partially_completed";
      stateReason = `Recipient credited ${creditedAmount.amount} of ${instructed.amount} minor units of ${instructed.currency}`;
    } else if (creditedAmount && instructed && creditedAmount.currency === instructed.currency && cmp(fromJSON(creditedAmount), fromJSON(instructed)) > 0) {
      state = "completed";
      stateReason = `All stages reached, but the recipient was credited ${creditedAmount.amount} against ${instructed.amount} minor units of ${instructed.currency} instructed (overcredit)`;
      flags.push({ code: "overcredit", message: stateReason, eventIds: live.filter((e) => e.stage === "recipient_credit" || e.stage === "payout_instruction").map((e) => e.id) });
    } else {
      state = "completed";
      stateReason = "All expected stages verified";
    }
  } else if (failedExpected.length > 0) {
    const f = failedExpected[failedExpected.length - 1];
    const ev = [...live].reverse().find((e) => e.stage === f?.s && e.status === "failed");
    state = "failed";
    stateReason = `${f?.s} failed${ev?.errorCode ? ` with ${ev.errorCode}` : ""} and no later stage succeeded`;
  } else if (
    furthestStage &&
    PROVIDER_SUCCESS_STAGES.has(furthestStage) &&
    furthestSucceeded < expectedStages.length - 1 &&
    !expectedStages.slice(furthestSucceeded + 1).some((s) => byStage.has(s)) &&
    minutesBetween(furthestLeg?.completedAt ?? lastEventAt, asOf) > config.confirmationWindowMinutes
  ) {
    state = "unverified";
    stateReason = `Provider reported ${furthestStage} succeeded at ${furthestLeg?.completedAt}, with no downstream evidence after ${config.confirmationWindowMinutes} minutes`;
    flags.push({
      code: "success_without_downstream",
      message: stateReason,
      eventIds: furthestLeg?.attempts.flatMap((a) => a.eventIds) ?? [],
      stage: furthestStage,
    });
  } else if (minutesBetween(lastEventAt, asOf) > config.staleAfterMinutes) {
    state = "stuck";
    stateReason = `No progress since ${lastLive?.stage} ${lastLive?.status} at ${lastEventAt} (${minutesBetween(lastEventAt, asOf)} minutes)`;
    flags.push({ code: "stale", message: stateReason, eventIds: lastLive ? [lastLive.id] : [], stage: lastLive?.stage });
  } else {
    state = "in_flight";
    stateReason = `Last event ${lastLive?.stage} ${lastLive?.status} at ${lastEventAt}`;
  }

  // Error signature for cohorting.
  let errorSignature: string | undefined;
  if (state === "failed") {
    const ev = [...live].reverse().find((e) => e.status === "failed");
    errorSignature = `${ev?.stage}:failed:${ev?.errorCode ?? "unspecified"}`;
  } else if (state === "stuck") errorSignature = `${lastLive?.stage}:${lastLive?.status}:no_progress`;
  else if (state === "unverified") errorSignature = `${furthestStage}:succeeded:no_downstream_confirmation`;
  else if (state === "reversed") errorSignature = flags.some((x) => x.code === "reversal_after_settlement") ? "reversal:after_settlement" : "reversal:before_settlement";
  else if (state === "returned") errorSignature = "return:returned";
  else if (state === "partially_completed") errorSignature = "recipient_credit:partial";

  // Conflicting payment ids joined through other references.
  const paymentIds = uniqSorted(live.map((e) => e.refs.paymentId));
  if (paymentIds.length > 1) {
    flags.push({
      code: "conflicting_payment_ids",
      message: `Events with different payment ids (${paymentIds.join(", ")}) share other references`,
      eventIds: live.filter((e) => e.refs.paymentId).map((e) => e.id),
    });
  }

  const attrs: EventAttributes = {};
  for (const key of ["corridor", "endpoint", "webhookProcessor", "integrationVersion", "network", "service"] as const) {
    // Attributes describing the processing path come from the latest event that carries them.
    const v = [...live].reverse().find((e) => e.attributes[key])?.attributes[key];
    if (v) attrs[key] = v;
  }
  attrs.route = route;
  attrs.direction = (mode(live.map((e) => e.attributes.direction)) as "outbound" | "inbound" | undefined) ?? "outbound";

  const mainEvents = live.filter((e) => (MAIN_STAGES as readonly string[]).includes(e.stage));
  const provider = (mainEvents[mainEvents.length - 1] ?? lastLive)?.provider ?? "unknown";

  const id = paymentIds[0] ?? `ref_${referenceKeys(sorted[0] as CanonicalEvent)[0]?.replace(/[^a-zA-Z0-9:_-]/g, "") ?? "unknown"}`;

  return {
    id,
    workspaceId,
    refs: {
      paymentIds,
      endToEndRefs: uniqSorted(live.map((e) => e.refs.endToEndRef)),
      providerRefs: uniqSorted(live.map((e) => e.refs.providerRef)),
      txHashes: uniqSorted(live.map((e) => e.refs.txHash)),
      ledgerRefs: uniqSorted(live.map((e) => e.refs.ledgerRef)),
    },
    provider,
    providers: uniqSorted(live.map((e) => e.provider)),
    route,
    corridor: attrs.corridor,
    network: attrs.network,
    direction: attrs.direction,
    sourceCurrency: originalAmount?.currency,
    destinationCurrency,
    originalAmount,
    currentAmount,
    creditedAmount,
    state,
    stateReason,
    lastVerifiedEvent: lastVerified ? { eventId: lastVerified.id, stage: lastVerified.stage, status: lastVerified.status, occurredAt: lastVerified.occurredAt } : undefined,
    completeness: {
      present: expectedStages.length - missingStages.length,
      expected: expectedStages.length,
      missingStages,
    },
    legs,
    events: spineEvents,
    flags: flags.sort((a, b) => (a.code !== b.code ? (a.code < b.code ? -1 : 1) : (a.eventIds[0] ?? "") < (b.eventIds[0] ?? "") ? -1 : 1)),
    attributes: attrs,
    customerRef: mode(live.map((e) => e.customerRef)),
    walletAddress: mode(live.map((e) => e.walletAddress)),
    errorSignature,
    firstEventAt,
    lastEventAt,
    asOf,
    demo: sorted.every((e) => e.demo),
  };
}

function finishAttempt(a: { attempt: number; events: CanonicalEvent[]; providerRef?: string }): LegAttempt {
  const last = a.events[a.events.length - 1];
  return {
    attempt: a.attempt,
    state: attemptStateOf(last?.status ?? "pending"),
    providerRef: a.providerRef,
    eventIds: a.events.map((e) => e.id),
    startedAt: a.events[0]?.occurredAt ?? "",
    endedAt: last?.occurredAt ?? "",
  };
}

export function reconstructAll(events: CanonicalEvent[], asOf: string, config: SpineConfig = DEFAULT_SPINE_CONFIG): Payment[] {
  const groups = groupEventsIntoPayments(events);
  const payments = [...groups.values()].map((g) => reconstructPayment(g, asOf, config));
  return payments.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
