import type { HypothesisStatus, IncidentStatus } from "../domain/types";
import { audit, requireRole, type ServiceContext, ServiceError } from "./context";
import { applyDecisions } from "./pipeline";

const INCIDENT_STATUSES: IncidentStatus[] = ["open", "investigating", "mitigated", "resolved"];
const HYPOTHESIS_STATUSES: HypothesisStatus[] = ["hypothesis", "confirmed", "rejected"];

/**
 * People decide; the engine never does. A decision is stored apart from the
 * derived incident so a rebuild re-applies it, and every decision is audited.
 */
export async function setIncidentStatus(ctx: ServiceContext, incidentId: string, status: IncidentStatus, note?: string) {
  await requireRole(ctx, "analyst");
  if (!INCIDENT_STATUSES.includes(status)) throw new ServiceError("invalid", `Status must be one of ${INCIDENT_STATUSES.join(", ")}`);
  const inc = await ctx.repo.getIncident(ctx.workspaceId, incidentId);
  if (!inc) throw new ServiceError("not_found", `No incident ${incidentId}`);
  const decision = { workspaceId: ctx.workspaceId, targetType: "incident" as const, targetId: incidentId, value: status, note: note?.slice(0, 2000), decidedBy: ctx.accountId, decidedAt: ctx.now() };
  await ctx.repo.saveDecision(decision);
  const [updated] = applyDecisions([inc], [decision], [inc]);
  if (updated) await ctx.repo.saveIncident(ctx.workspaceId, updated);
  await audit(ctx, "incident.status_changed", "incident", incidentId, { from: inc.status, to: status, note: decision.note });
  return updated;
}

export async function decideHypothesis(ctx: ServiceContext, incidentId: string, hypothesisId: string, status: HypothesisStatus, note?: string) {
  await requireRole(ctx, "analyst");
  if (!HYPOTHESIS_STATUSES.includes(status)) throw new ServiceError("invalid", `Status must be one of ${HYPOTHESIS_STATUSES.join(", ")}`);
  const inc = await ctx.repo.getIncident(ctx.workspaceId, incidentId);
  const h = inc?.hypotheses.find((x) => x.id === hypothesisId);
  if (!inc || !h) throw new ServiceError("not_found", `No hypothesis ${hypothesisId} on incident ${incidentId}`);
  if (status === "confirmed" && !note?.trim()) throw new ServiceError("invalid", "Confirming a root cause needs a note naming the evidence that confirmed it");
  const decision = {
    workspaceId: ctx.workspaceId,
    targetType: "hypothesis" as const,
    targetId: hypothesisId,
    value: status,
    note: note?.slice(0, 2000),
    decidedBy: ctx.accountId,
    decidedAt: ctx.now(),
  };
  await ctx.repo.saveDecision(decision);
  const [updated] = applyDecisions([inc], [decision], [inc]);
  if (updated) await ctx.repo.saveIncident(ctx.workspaceId, updated);
  await audit(ctx, "hypothesis.decided", "hypothesis", hypothesisId, { incidentId, from: h.status, to: status, note: decision.note });
  return updated;
}

export async function setFindingStatus(ctx: ServiceContext, findingId: string, status: "open" | "acknowledged" | "resolved") {
  await requireRole(ctx, "analyst");
  if (!["open", "acknowledged", "resolved"].includes(status)) throw new ServiceError("invalid", "Unknown finding status");
  const ok = await ctx.repo.updateFindingStatus(ctx.workspaceId, findingId, status);
  if (!ok) throw new ServiceError("not_found", `No finding ${findingId}`);
  await audit(ctx, "finding.status_changed", "finding", findingId, { to: status });
  return { id: findingId, status };
}
