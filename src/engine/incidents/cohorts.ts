import { deterministicId } from "../../domain/ids";
import { format, fromJSON } from "../../domain/money";
import {
  type AttributeStat,
  type CohortAttribute,
  type EngineeringChange,
  type Incident,
  type Payment,
  PROBLEM_STATES,
  type ReconciliationFinding,
  type Severity,
  STAGE_LABEL,
  type Stage,
} from "../../domain/types";
import { computeExposure } from "../exposure";
import { generateHypotheses } from "./hypotheses";
import { fmt, twoProportionZ } from "./stats";

export interface CohortConfig {
  /** Smallest group of problem payments treated as an incident cohort. */
  minSupport: number;
  /** Share of the cohort that must carry a value for it to count as shared. */
  minCoverage: number;
  /** z-score above which a shared value is considered distinguishing against the baseline. */
  zThreshold: number;
  /** Minimum lift (rate with value / overall rate) for a value to count as distinguishing. */
  minLift: number;
  /** How far before onset a deployment is considered. */
  deploymentLookbackMinutes: number;
}

export const DEFAULT_COHORT_CONFIG: CohortConfig = {
  minSupport: 5,
  minCoverage: 0.8,
  zThreshold: 3,
  minLift: 1.5,
  deploymentLookbackMinutes: 360,
};

/** Significant against the baseline AND meaningfully over-represented (a value most payments share is not a lead). */
export function isDistinguishing(s: AttributeStat, config: CohortConfig): boolean {
  return Number.parseFloat(s.zScore) >= config.zThreshold && Number.parseFloat(s.lift) >= config.minLift;
}

export const COHORT_ATTRIBUTES: CohortAttribute[] = [
  "provider",
  "corridor",
  "endpoint",
  "webhookProcessor",
  "route",
  "integrationVersion",
  "network",
];

export const ATTRIBUTE_LABEL: Record<CohortAttribute, string> = {
  provider: "Provider",
  corridor: "Payout corridor",
  endpoint: "API endpoint",
  webhookProcessor: "Webhook processor",
  route: "Payment route",
  errorSignature: "Error signature",
  integrationVersion: "Integration version",
  network: "Network",
  timeWindow: "Processing time window",
};

export function attributeValue(p: Payment, a: CohortAttribute): string | undefined {
  switch (a) {
    case "provider":
      return p.provider;
    case "corridor":
      return p.corridor;
    case "network":
      return p.network;
    case "route":
      return p.route;
    case "errorSignature":
      return p.errorSignature;
    case "timeWindow":
      return undefined;
    default:
      return p.attributes[a];
  }
}

export function isProblem(p: Payment): boolean {
  return PROBLEM_STATES.has(p.state);
}

/** When the payment's problem became observable: its last event (stall, failure, unconfirmed success). */
export function problemTime(p: Payment): string {
  return p.lastEventAt;
}

export function attributeStat(a: CohortAttribute, v: string, cohort: Payment[], baseline: Payment[]): AttributeStat {
  const support = cohort.filter((p) => attributeValue(p, a) === v).length;
  const withV = baseline.filter((p) => attributeValue(p, a) === v);
  const nV = withV.length;
  const nRest = baseline.length - nV;
  const x2 = cohort.length - support;
  const rateWith = nV === 0 ? 0 : support / nV;
  const rateWithout = nRest === 0 ? 0 : x2 / nRest;
  const overall = baseline.length === 0 ? 0 : cohort.length / baseline.length;
  return {
    attribute: a,
    value: v,
    support,
    problemTotal: cohort.length,
    baselineWithValue: nV,
    baselineTotal: baseline.length,
    rateWith: fmt(rateWith, 4),
    rateWithout: fmt(rateWithout, 4),
    lift: overall === 0 ? "0.00" : fmt(rateWith / overall),
    zScore: fmt(twoProportionZ(support, nV, x2, nRest)),
  };
}

function signatureText(sig: string): string {
  const [stage, status, detail] = sig.split(":");
  const label = STAGE_LABEL[stage as Stage] ?? stage;
  if (detail === "no_progress") return `stuck at ${label.toLowerCase()} (${status}, no progress)`;
  if (detail === "no_downstream_confirmation") return `${label.toLowerCase()} reported succeeded with no downstream confirmation`;
  if (status === "failed") return `failed at ${label.toLowerCase()} with ${detail}`;
  return sig.replace(/_/g, " ");
}

function severityFor(count: number, exposureLines: number, hasCritical: boolean): Severity {
  if (count >= 50 || hasCritical) return "critical";
  if (count >= 10 || exposureLines > 1) return "high";
  return "medium";
}

/**
 * Groups problem payments into incident cohorts. A cohort is a set of
 * payments with the same failure signature; the attributes they share are
 * tested against the baseline population with a two-proportion z-test, and
 * the distinguishing ones define the cohort's membership. Every statistic
 * is reported so the grouping can be checked by hand.
 */
export function detectIncidents(input: {
  workspaceId: string;
  payments: Payment[];
  findings: ReconciliationFinding[];
  changes: EngineeringChange[];
  now: string;
  config?: CohortConfig;
}): Incident[] {
  const config = input.config ?? DEFAULT_COHORT_CONFIG;
  const baseline = input.payments;
  const problems = baseline.filter(isProblem);
  const bySignature = new Map<string, Payment[]>();
  for (const p of problems) {
    const sig = p.errorSignature ?? `${p.state}:unspecified`;
    bySignature.set(sig, [...(bySignature.get(sig) ?? []), p]);
  }

  const incidents: Incident[] = [];
  for (const [signature, group] of [...bySignature.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (group.length < config.minSupport) continue;

    // Attribute values carried by most of the group, tested against the baseline.
    const candidate: AttributeStat[] = [];
    for (const a of COHORT_ATTRIBUTES) {
      const values = new Map<string, number>();
      for (const p of group) {
        const v = attributeValue(p, a);
        if (v) values.set(v, (values.get(v) ?? 0) + 1);
      }
      for (const [v, n] of [...values.entries()].sort()) {
        if (n / group.length >= config.minCoverage) candidate.push(attributeStat(a, v, group, baseline));
      }
    }
    const distinguishing = candidate.filter((s) => isDistinguishing(s, config));

    // Membership: the group restricted to the single most distinguishing value. Values that cover
    // only part of the group are reported, never used to drop members (that would hide e.g. a
    // second corridor affected by the same cause).
    const primary = [...distinguishing].sort((a, b) => Number.parseFloat(b.zScore) - Number.parseFloat(a.zScore) || (a.attribute < b.attribute ? -1 : 1))[0];
    let cohort = primary ? group.filter((p) => attributeValue(p, primary.attribute) === primary.value) : group;
    if (cohort.length < config.minSupport) cohort = group;
    cohort = [...cohort].sort((a, b) => (a.id < b.id ? -1 : 1));

    const shared = candidate.map((s) => attributeStat(s.attribute, s.value, cohort, baseline));
    const times = cohort.map(problemTime).sort();
    const onsetAt = times[0] ?? input.now;
    const lastAt = times[times.length - 1] ?? input.now;
    const inWindow = baseline.filter((p) => problemTime(p) >= onsetAt && problemTime(p) <= lastAt);
    const timeStat: AttributeStat = {
      ...attributeStat("timeWindow", `${onsetAt}/${lastAt}`, cohort, baseline),
      support: cohort.length,
      baselineWithValue: inWindow.length,
    };
    const tz = twoProportionZ(cohort.length, inWindow.length, 0, baseline.length - inWindow.length);
    timeStat.rateWith = fmt(inWindow.length === 0 ? 0 : cohort.length / inWindow.length, 4);
    timeStat.rateWithout = "0.0000";
    timeStat.zScore = fmt(tz);
    shared.push(timeStat);

    const differing: Incident["differingAttributes"] = [];
    for (const a of COHORT_ATTRIBUTES) {
      const dist: Record<string, number> = {};
      for (const p of cohort) {
        const v = attributeValue(p, a) ?? "(none)";
        dist[v] = (dist[v] ?? 0) + 1;
      }
      if (Object.keys(dist).length > 1) differing.push({ attribute: a, values: dist });
    }

    const cohortIds = new Set(cohort.map((p) => p.id));
    const cohortFindings = input.findings.filter((f) => cohortIds.has(f.paymentId));
    const exposure = computeExposure(cohort, cohortFindings);
    // Suspected: distinguishing values that every cohort member carries.
    const suspected = shared
      .filter((s) => s.attribute !== "timeWindow" && s.support === cohort.length && isDistinguishing(s, config))
      .map((s) => ({ attribute: s.attribute, value: s.value }));
    const id = deterministicId("inc", input.workspaceId, signature, ...suspected.map((s) => `${s.attribute}=${s.value}`), onsetAt.slice(0, 13));
    const hypotheses = generateHypotheses({ incidentId: id, cohort, baseline, distinguishing: shared.filter((s) => s.attribute !== "timeWindow"), changes: input.changes, onsetAt, signature, config });

    const where = suspected.filter((s) => s.attribute === "provider" || s.attribute === "endpoint" || s.attribute === "corridor").map((s) => s.value);
    const title = `${cohort.length} payments ${signatureText(signature)}${where.length ? ` — ${where.join(" · ")}` : ""}`;
    const exposureText = exposure.lines
      .filter((l) => l.category !== "potential_duplicate")
      .map((l) => format(fromJSON({ amount: l.amount, currency: l.currency })))
      .join(", ");
    const relatedChangeIds = [...new Set(hypotheses.flatMap((h) => h.relatedChangeIds))].sort();
    const topDeploy = hypotheses.find((h) => h.category === "deployment");
    const owner = topDeploy ? input.changes.find((c) => topDeploy.relatedChangeIds.includes(c.id) && c.author)?.author : undefined;

    incidents.push({
      id,
      workspaceId: input.workspaceId,
      title,
      description: `${cohort.length} payments share the failure signature "${signature}" between ${onsetAt} and ${lastAt}. ${
        suspected.length
          ? `They share ${suspected.map((s) => `${ATTRIBUTE_LABEL[s.attribute].toLowerCase()} ${s.value}`).join(", ")}, each over-represented against the ${baseline.length}-payment baseline (z ≥ ${config.zThreshold}, lift ≥ ${config.minLift}).`
          : "No attribute distinguishes them from the baseline; they share only the failure signature."
      } Uncertain value: ${exposureText || "none recorded"}. Grouping is statistical; causes below are hypotheses.`,
      severity: severityFor(cohort.length, exposure.lines.length, cohortFindings.some((f) => f.severity === "critical")),
      status: "open",
      detectedAt: input.now,
      updatedAt: input.now,
      onsetAt,
      suspected,
      paymentIds: cohort.map((p) => p.id),
      sharedAttributes: shared,
      differingAttributes: differing,
      failureSignature: signature,
      exposure,
      hypotheses,
      relatedChangeIds,
      engineeringOwner: owner,
      jiraKeys: [...new Set(hypotheses.flatMap((h) => h.relatedJiraKeys))].sort(),
      nextSteps: nextSteps(signature, hypotheses),
      method: `Problem payments grouped by failure signature (min ${config.minSupport}); attributes shared by ≥${Math.round(config.minCoverage * 100)}% of the group tested against all ${baseline.length} payments in scope with a two-proportion z-test (z ≥ ${config.zThreshold} and lift ≥ ${config.minLift}); deployments considered up to ${config.deploymentLookbackMinutes} minutes before onset.`,
      demo: cohort.every((p) => p.demo),
    });
  }
  return incidents.sort((a, b) => (a.onsetAt !== b.onsetAt ? (a.onsetAt < b.onsetAt ? -1 : 1) : a.id < b.id ? -1 : 1));
}

function nextSteps(signature: string, hypotheses: Incident["hypotheses"]): string[] {
  const steps: string[] = [];
  const top = hypotheses[0];
  if (signature.includes("no_progress") || signature.includes("no_downstream")) {
    steps.push("Hold automatic retries for the cohort until each payment's status is confirmed with the provider (a retry on an unconfirmed payout risks a duplicate settlement).");
  }
  if (top?.category === "deployment") {
    steps.push(`Compare ${top.title.replace(/^Deployment /, "")} logs and error rates before and after the deploy; decide on rollback with the service owner.`);
  }
  if (hypotheses.some((h) => h.category === "provider")) {
    steps.push("Send the provider a sample of affected references (Evidence tab) and ask for their status and any incident on their side.");
  }
  steps.push("Confirm or reject each hypothesis below with the missing evidence it lists; record the decision on the incident.");
  steps.push("Link a Jira investigation so engineering work and this cohort stay connected.");
  return steps;
}
