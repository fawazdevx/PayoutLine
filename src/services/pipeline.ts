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
 * the UI shows that clock whenever it is in use.
 */
export async function analysisClock(ctx: ServiceContext): Promise<{ asOf: string; demoClock: boolean }> {
  const pinned = await ctx.repo.getMeta(ctx.workspaceId, DEMO_CLOCK_KEY);
  return pinned ? { asOf: pinned, demoClock: true } : { asOf: ctx.now(), demoClock: false };
}

export function spineConfigFrom(c: ReconciliationConfig): SpineConfig {
  return { staleAfterMinutes: c.staleAfterMinutes, confirmationWindowMinutes: c.confirmationWindowMinutes, duplicateWindowMinutes: c.duplicateWindowMinutes };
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
  const payments = reconstructAll(events, asOf, spineConfigFrom(settings.recon));
  await ctx.repo.replacePayments(ws, payments);

  const ledger = await ctx.repo.listLedgerEntries(ws);
  const { run, findings } = runReconciliation({ workspaceId: ws, payments, ledger, config: settings.recon, asOf, now, triggeredBy: opts.triggeredBy ?? `system (${opts.reason})` });
  await ctx.repo.saveReconciliation(ws, run, findings);

  const changes = await ctx.repo.listChanges(ws);
  const detected = detectIncidents({ workspaceId: ws, payments, findings, changes, now });
  const merged = applyDecisions(detected, await ctx.repo.listDecisions(ws), await ctx.repo.listIncidents(ws));
  await ctx.repo.replaceIncidents(ws, merged);

  const summary: RebuildSummary = { at: now, asOf, demoClock, reason: opts.reason, events: events.length, payments: payments.length, findings: findings.length, incidents: merged.length, runId: run.id };
  await ctx.repo.setMeta(ws, LAST_REBUILD_KEY, JSON.stringify(summary));
  return summary;
}
