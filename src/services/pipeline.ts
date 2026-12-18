import type { Incident, ReconciliationConfig } from "../domain/types";
import { detectIncidents } from "../engine/incidents/cohorts";
import { runReconciliation } from "../engine/reconciliation";
import { reconstructAll, type SpineConfig } from "../engine/spine/reconstruct";
import type { Decision } from "../storage/repository";
import { getSettings, type ServiceContext } from "./context";

export const DEMO_CLOCK_KEY = "demo_clock";
export const LAST_REBUILD_KEY = "last_rebuild";

/**
 * The time the analysis is evaluated at. Real data uses the current time.
 * A seeded demo dataset pins its own clock so its scenarios stay reproducible;
 * the pin applies to demo payments only, and the UI shows it whenever it is in use.
 */
export async function analysisClock(ctx: ServiceContext): Promise<{ asOf: string; demoClock: boolean }> {
  const pinned = await ctx.repo.getMeta(ctx.workspaceId, DEMO_CLOCK_KEY);
  return pinned ? { asOf: pinned, demoClock: true } : { asOf: ctx.now(), demoClock: false };
}

export function spineConfigFrom(c: ReconciliationConfig): SpineConfig {
  return { staleAfterMinutes: c.staleAfterMinutes, confirmationWindowMinutes: c.confirmationWindowMinutes, duplicateWindowMinutes: c.duplicateWindowMinutes };
}

/**
 * Incident ids derive from the cohort's signature, suspected attributes and
 * onset hour, so new data can shift them. A detected incident with the same
 * failure signature that shares at least half of a prior incident's payments
 * is the same incident: it keeps the prior id, and its hypotheses keep the
 * prior hypothesis ids by title, so decisions and Jira links stay attached.
 */
export function carryForwardIds(detected: Incident[], prior: Incident[]): Incident[] {
  const claimed = new Set<string>();
  const detectedIds = new Set(detected.map((d) => d.id));
  return detected.map((inc) => {
    if (prior.some((p) => p.id === inc.id)) {
      claimed.add(inc.id);
      return inc;
    }
    const members = new Set(inc.paymentIds);
    const match = prior
      .filter((p) => p.failureSignature === inc.failureSignature && !claimed.has(p.id) && !detectedIds.has(p.id))
      .map((p) => ({ p, overlap: p.paymentIds.filter((id) => members.has(id)).length }))
      .filter((m) => m.overlap * 2 >= Math.min(m.p.paymentIds.length, inc.paymentIds.length) && m.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap || (a.p.id < b.p.id ? -1 : 1))[0];
    if (!match) return inc;
    claimed.add(match.p.id);
    const priorHyp = new Map(match.p.hypotheses.map((h) => [h.title, h.id]));
    return {
      ...inc,
      id: match.p.id,
      jiraKeys: [...new Set([...match.p.jiraKeys, ...inc.jiraKeys])].sort(),
      hypotheses: inc.hypotheses.map((h) => ({ ...h, id: priorHyp.get(h.title) ?? h.id, incidentId: match.p.id })),
    };
  });
}

/** Human decisions are applied on top of engine output; the engine never sets them. */
export function applyDecisions(incidents: Incident[], decisions: Decision[], prior: Incident[]): Incident[] {
  const byTarget = new Map(decisions.map((d) => [d.targetId, d]));
  const priorById = new Map(prior.map((i) => [i.id, i]));
  return incidents.map((inc) => {
    const old = priorById.get(inc.id);
    const d = byTarget.get(inc.id);
    return {
      ...inc,
      detectedAt: old?.detectedAt ?? inc.detectedAt,
      status: (d?.value as Incident["status"] | undefined) ?? inc.status,
      updatedAt: d && d.decidedAt > inc.updatedAt ? d.decidedAt : inc.updatedAt,
      hypotheses: inc.hypotheses.map((h) => {
        const hd = byTarget.get(h.id);
        return hd ? { ...h, status: hd.value as typeof h.status, decidedBy: hd.decidedBy, decidedAt: hd.decidedAt } : h;
      }),
    };
  });
}

export interface RebuildSummary {
  at: string;
  asOf: string;
  demoClock: boolean;
  reason: string;
  events: number;
  payments: number;
  findings: number;
  incidents: number;
  runId: string;
}

/**
 * Recomputes everything derived from stored events: payment spines,
 * reconciliation findings and incident cohorts. Raw and canonical events are
 * only read.
 *
 * shortcut: runs synchronously inside the invoking function (fine up to a few
 * thousand payments within Forge's 25 s resolver limit); move to an async
 * event consumer with checkpointing when a workspace grows beyond that.
 */
export async function rebuild(ctx: ServiceContext, opts: { reason: string; triggeredBy?: string }): Promise<RebuildSummary> {
  const ws = ctx.workspaceId;
  const settings = await getSettings(ctx);
  const { asOf, demoClock } = await analysisClock(ctx);
  const now = ctx.now();

  const events = await ctx.repo.listCanonicalEvents(ws);
  // A pinned demo clock applies to demo events only; real data is always evaluated at the current time.
  const spineCfg = spineConfigFrom(settings.recon);
  const payments = demoClock
    ? [
        ...reconstructAll(
          events.filter((e) => e.demo),
          asOf,
          spineCfg,
        ),
        ...reconstructAll(
          events.filter((e) => !e.demo),
          now,
          spineCfg,
        ),
      ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    : reconstructAll(events, asOf, spineCfg);
  await ctx.repo.replacePayments(ws, payments);

  const ledger = await ctx.repo.listLedgerEntries(ws);
  const { run, findings } = runReconciliation({
    workspaceId: ws,
    payments,
    ledger,
    config: settings.recon,
    asOf,
    asOfFor: (p) => (demoClock && !p.demo ? now : asOf),
    now,
    triggeredBy: opts.triggeredBy ?? `system (${opts.reason})`,
  });
  await ctx.repo.saveReconciliation(ws, run, findings);

  const changes = await ctx.repo.listChanges(ws);
  const detected = detectIncidents({ workspaceId: ws, payments, findings, changes, now });
  const prior = await ctx.repo.listIncidents(ws);
  const merged = applyDecisions(carryForwardIds(detected, prior), await ctx.repo.listDecisions(ws), prior);
  await ctx.repo.replaceIncidents(ws, merged);

  const summary: RebuildSummary = {
    at: now,
    asOf,
    demoClock,
    reason: opts.reason,
    events: events.length,
    payments: payments.length,
    findings: findings.length,
    incidents: merged.length,
    runId: run.id,
  };
  await ctx.repo.setMeta(ws, LAST_REBUILD_KEY, JSON.stringify(summary));
  return summary;
}
