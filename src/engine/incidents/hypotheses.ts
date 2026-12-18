import { deterministicId } from "../../domain/ids";
import { minutesBetween } from "../../domain/time";
import type { AttributeStat, CohortAttribute, EngineeringChange, Observation, Payment, RootCauseHypothesis } from "../../domain/types";
import type { CohortConfig } from "./cohorts";
import { attributeValue, isProblem, problemTime } from "./cohorts";
import { pct } from "./stats";

const CATEGORY: Partial<Record<CohortAttribute, RootCauseHypothesis["category"]>> = {
  provider: "provider",
  endpoint: "endpoint",
  webhookProcessor: "webhook_processor",
  integrationVersion: "integration",
  corridor: "corridor",
  network: "network",
  route: "route",
};

const NOUN: Partial<Record<CohortAttribute, string>> = {
  provider: "Provider",
  endpoint: "Endpoint",
  webhookProcessor: "Webhook processor",
  integrationVersion: "Integration version",
  corridor: "Corridor",
  network: "Network",
  route: "Route",
};

function strengthOf(score: number, hasNonTimingEvidence: boolean): RootCauseHypothesis["strength"] {
  if (!hasNonTimingEvidence) return "weak";
  return score >= 70 ? "strong" : score >= 40 ? "moderate" : "weak";
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

interface Input {
  incidentId: string;
  cohort: Payment[];
  baseline: Payment[];
  distinguishing: AttributeStat[];
  changes: EngineeringChange[];
  onsetAt: string;
  signature: string;
  config: CohortConfig;
}

/**
 * Explainable hypotheses for one cohort. Scores are an evidence tally with a
 * named reason per point, never a probability. Every hypothesis starts with
 * status "hypothesis"; only a person can confirm or reject it.
 */
export function generateHypotheses(input: Input): RootCauseHypothesis[] {
  const { cohort, baseline, onsetAt, config } = input;
  const ids = cohort.map((p) => p.id);
  const out: RootCauseHypothesis[] = [];
  const healthy = baseline.filter((p) => !isProblem(p));
  const sample = (list: Payment[]) => list.slice(0, 12).map((p) => p.id);
  const significant = input.distinguishing.filter((s) => Number.parseFloat(s.zScore) >= config.zThreshold);
  const narrowest = [...significant].sort((a, b) => a.baselineWithValue - b.baselineWithValue)[0];

  // 1. One hypothesis per distinguishing attribute value.
  for (const s of significant) {
    const category = CATEGORY[s.attribute];
    if (!category) continue;
    const z = Number.parseFloat(s.zScore);
    const coverage = s.support / s.problemTotal;
    const healthyWith = healthy.filter((p) => attributeValue(p, s.attribute) === s.value && problemTime(p) >= onsetAt);
    const breakdown: RootCauseHypothesis["scoreBreakdown"] = [
      { factor: "coverage", points: Math.round(30 * coverage), reason: `${s.support} of ${s.problemTotal} cohort payments carry ${s.value}` },
      {
        factor: "contrast",
        points: Math.round(Math.min(25, z * 2)),
        reason: `failure rate ${pct(s.support, s.baselineWithValue)} with the value vs ${(Number.parseFloat(s.rateWithout) * 100).toFixed(1)}% without (z = ${s.zScore})`,
      },
    ];
    if (narrowest && narrowest.attribute === s.attribute && narrowest.value === s.value && significant.length > 1) {
      breakdown.push({ factor: "specificity", points: 15, reason: "narrowest distinguishing value: it explains the cohort with the fewest unaffected payments" });
    }
    if (healthyWith.length > 0) {
      breakdown.push({ factor: "counter-examples", points: -Math.min(30, healthyWith.length * 3), reason: `${healthyWith.length} payments with the same value completed normally after onset` });
    }
    const supporting: Observation[] = [
      { kind: "fact", text: `${s.support} of ${s.problemTotal} cohort payments have ${NOUN[s.attribute]?.toLowerCase()} ${s.value}.`, recordIds: sample(cohort) },
      {
        kind: "fact",
        text: `${s.support} of ${s.baselineWithValue} payments with ${s.value} are in the cohort, against ${(Number.parseFloat(s.rateWithout) * 100).toFixed(1)}% of payments without it (two-proportion z = ${s.zScore}).`,
        recordIds: [],
      },
    ];
    const contradicting: Observation[] = [];
    if (healthyWith.length > 0) {
      contradicting.push({ kind: "fact", text: `${healthyWith.length} payments with ${s.value} completed normally after ${onsetAt}.`, recordIds: sample(healthyWith) });
    }
    if (coverage < 1) {
      const without = cohort.filter((p) => attributeValue(p, s.attribute) !== s.value);
      contradicting.push({ kind: "fact", text: `${without.length} cohort payments do not have ${s.value}.`, recordIds: sample(without) });
    }
    if (s.attribute === "provider") {
      const otherSig = significant.filter((x) => x.attribute !== "provider");
      if (otherSig.length > 0 && healthyWith.length > 0) {
        contradicting.push({
          kind: "interpretation",
          text: `Payments to ${s.value} that did not go through ${otherSig.map((x) => x.value).join(" / ")} kept completing, which points away from a provider-wide outage.`,
          recordIds: sample(healthyWith),
        });
      }
    }
    const score = clamp(breakdown.reduce((a, b) => a + b.points, 0));
    out.push({
      id: deterministicId("hyp", input.incidentId, s.attribute, s.value),
      incidentId: input.incidentId,
      title: `${NOUN[s.attribute]} ${s.value} is the common factor`,
      category,
      status: "hypothesis",
      score,
      scoreBreakdown: breakdown,
      strength: strengthOf(score, true),
      supporting,
      contradicting,
      missingEvidence: missingFor(s.attribute, s.value),
      relatedPaymentIds: ids,
      relatedChangeIds: [],
      relatedJiraKeys: [],
    });
  }

  // 2. Deployments of services the cohort ran through, before onset.
  const processorValues = new Set(cohort.flatMap((p) => [p.attributes.webhookProcessor, p.attributes.service, p.attributes.integrationVersion, p.attributes.endpoint]).filter((v): v is string => !!v));
  const matchesService = (c: EngineeringChange) => [...processorValues].some((v) => v.toLowerCase().includes(c.service.toLowerCase()));
  const deployments = input.changes
    .filter((c) => c.kind === "deployment" && matchesService(c))
    .filter((c) => {
      const gap = minutesBetween(c.occurredAt, onsetAt);
      return gap >= -60 && gap <= config.deploymentLookbackMinutes;
    })
    .sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : -1));

  for (const d of deployments) {
    const gap = minutesBetween(d.occurredAt, onsetAt);
    const breakdown: RootCauseHypothesis["scoreBreakdown"] = [];
    const supporting: Observation[] = [];
    const contradicting: Observation[] = [];
    let versionEvidence = false;

    breakdown.push({ factor: "service match", points: 10, reason: `cohort payments were processed by ${d.service}` });
    if (gap < 0) {
      breakdown.push({ factor: "timing", points: -40, reason: `deployed ${-gap} minutes after onset` });
      contradicting.push({ kind: "fact", text: `The deployment at ${d.occurredAt} came after the first affected payment at ${onsetAt}.`, recordIds: [d.id] });
    } else if (gap <= 120) {
      breakdown.push({ factor: "timing", points: 15, reason: `onset ${gap} minutes after the deploy (timing alone is weak evidence)` });
      supporting.push({
        kind: "fact",
        text: `First affected payment at ${onsetAt}, ${gap} minutes after ${d.service}${d.version ? ` ${d.version}` : ""} was deployed at ${d.occurredAt}.`,
        recordIds: [d.id, ...ids.slice(0, 1)],
        at: d.occurredAt,
      });
    } else {
      breakdown.push({ factor: "timing", points: 5, reason: `onset ${gap} minutes after the deploy` });
    }

    if (d.version) {
      const version = d.version;
      const has = (p: Payment) => [p.attributes.webhookProcessor, p.attributes.integrationVersion, p.attributes.service].some((v) => v?.includes(version));
      const cohortWith = cohort.filter(has);
      const after = baseline.filter((p) => problemTime(p) >= d.occurredAt);
      const healthyWith = after.filter((p) => !isProblem(p) && has(p));
      const sameServiceOther = after.filter((p) => !isProblem(p) && !has(p) && [p.attributes.webhookProcessor, p.attributes.service].some((v) => v?.toLowerCase().includes(d.service.toLowerCase())));
      const share = cohort.length === 0 ? 0 : cohortWith.length / cohort.length;
      if (share >= 0.8) {
        versionEvidence = true;
        breakdown.push({ factor: "version split", points: 40, reason: `${cohortWith.length} of ${cohort.length} cohort payments ran on ${version}` });
        supporting.push({
          kind: "fact",
          text: `${cohortWith.length} of ${cohort.length} affected payments were processed by version ${version}.`,
          recordIds: cohortWith.slice(0, 12).map((p) => p.id),
        });
      } else {
        breakdown.push({ factor: "version split", points: -10, reason: `only ${cohortWith.length} of ${cohort.length} cohort payments ran on ${version}` });
        contradicting.push({
          kind: "fact",
          text: `Only ${cohortWith.length} of ${cohort.length} affected payments ran on ${version}.`,
          recordIds: cohort
            .filter((p) => !has(p))
            .slice(0, 12)
            .map((p) => p.id),
        });
      }
      if (sameServiceOther.length > 0) {
        breakdown.push({ factor: "control group", points: 10, reason: `${sameServiceOther.length} payments on another ${d.service} version completed after the deploy` });
        supporting.push({
          kind: "fact",
          text: `${sameServiceOther.length} payments processed by a different ${d.service} version completed normally in the same period.`,
          recordIds: sameServiceOther.slice(0, 12).map((p) => p.id),
        });
      }
      if (healthyWith.length > 0) {
        breakdown.push({ factor: "counter-examples", points: -Math.min(30, healthyWith.length * 3), reason: `${healthyWith.length} payments on ${version} completed normally after the deploy` });
        contradicting.push({ kind: "fact", text: `${healthyWith.length} payments on ${version} completed normally after the deploy.`, recordIds: healthyWith.slice(0, 12).map((p) => p.id) });
      }
    } else {
      contradicting.push({
        kind: "interpretation",
        text: "The deployment record has no version, so affected and unaffected payments cannot be split by version; only timing links them.",
        recordIds: [d.id],
      });
    }

    const related = input.changes.filter(
      (c) => c.id !== d.id && c.service === d.service && (c.version === d.version || Math.abs(minutesBetween(c.occurredAt, d.occurredAt)) <= 24 * 60) && c.kind !== "deployment",
    );
    const score = clamp(breakdown.reduce((a, b) => a + b.points, 0));
    out.push({
      id: deterministicId("hyp", input.incidentId, "deployment", d.id),
      incidentId: input.incidentId,
      title: `Deployment ${d.service}${d.version ? ` ${d.version}` : ""} (${d.occurredAt.slice(11, 16)} UTC) introduced the failure`,
      category: "deployment",
      status: "hypothesis",
      score: versionEvidence ? score : Math.min(score, 39),
      scoreBreakdown: versionEvidence ? breakdown : [...breakdown, { factor: "cap", points: 0, reason: "capped at weak: no evidence beyond timing" }],
      strength: strengthOf(score, versionEvidence),
      supporting,
      contradicting,
      missingEvidence: [
        `Error logs from ${d.service}${d.version ? ` ${d.version}` : ""} between ${d.occurredAt} and now`,
        related.length
          ? `Review of the change: ${related
              .map((r) => r.title)
              .slice(0, 2)
              .join("; ")}`
          : "The code diff shipped in this deployment",
        "Provider status for 3–5 affected references, to rule out a provider-side cause",
        "A canary or rollback comparison showing the failure stops on the previous version",
      ],
      relatedPaymentIds: ids,
      relatedChangeIds: [d.id, ...related.map((r) => r.id)].sort(),
      relatedJiraKeys: [...new Set([d.jiraKey, ...related.map((r) => r.jiraKey)].filter((k): k is string => !!k))].sort(),
    });
  }

  // 3. Delivery, not money: confirmations late or lost.
  if (input.signature.includes("no_progress") || input.signature.includes("no_downstream")) {
    const breakdown = [{ factor: "signature", points: 20, reason: "no failure event was received; the payments are silent, not rejected" }];
    out.push({
      id: deterministicId("hyp", input.incidentId, "data_quality"),
      incidentId: input.incidentId,
      title: "Status updates are delayed or not delivered (payments may have completed)",
      category: "data_quality",
      status: "hypothesis",
      score: 20,
      scoreBreakdown: breakdown,
      strength: "weak",
      supporting: [{ kind: "fact", text: `None of the ${cohort.length} payments received a failure event; each stopped without a terminal status.`, recordIds: ids.slice(0, 12) }],
      contradicting: [],
      missingEvidence: ["Provider status API response for a sample of affected references", "Webhook delivery logs (provider side and our ingress) for the affected window"],
      relatedPaymentIds: ids,
      relatedChangeIds: [],
      relatedJiraKeys: [],
    });
  }

  return out.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id < b.id ? -1 : 1));
}

function missingFor(attribute: CohortAttribute, value: string): string[] {
  switch (attribute) {
    case "provider":
      return [`${value}'s status page or incident notice for the window`, `${value}'s status for a sample of affected references`];
    case "endpoint":
      return [`HTTP status and latency of calls to ${value} during the window`, "Whether the provider changed this endpoint's contract"];
    case "webhookProcessor":
      return [`Consumer logs and dead-letter queue for ${value}`, "Whether webhook deliveries were received but not processed"];
    case "integrationVersion":
      return [`Change log for integration ${value}`, "Behaviour of the previous version on the same traffic"];
    default:
      return [`Whether other payments with ${value} outside this window behave normally`];
  }
}

/** The hypothesis to lead with: one a person confirmed, else the highest-scored one nobody rejected. */
export function leadingHypothesis<H extends { status: "hypothesis" | "confirmed" | "rejected" }>(hyps: H[]): H | undefined {
  return hyps.find((x) => x.status === "confirmed") ?? hyps.find((x) => x.status !== "rejected");
}

/** How a hypothesis reads in text: its decided status and who decided it, or that it is unconfirmed. */
export function hypothesisStatusText(x: { status: "hypothesis" | "confirmed" | "rejected"; decidedBy?: string }): string {
  return x.status === "confirmed" ? `CONFIRMED by ${x.decidedBy ?? "a person"}` : x.status === "rejected" ? `REJECTED by ${x.decidedBy ?? "a person"}` : "NOT confirmed";
}
