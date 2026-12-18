import { JIRA_KEY_RE } from "../atlassian/client";
import { deterministicId } from "../domain/ids";
import { format, fromJSON } from "../domain/money";
import type { AtlassianLink } from "../domain/types";
import { hypothesisStatusText, leadingHypothesis } from "../engine/incidents/hypotheses";
import { audit, requireRole, type ServiceContext, ServiceError } from "./context";

export interface CreateIssueRequest {
  targetType: "payment" | "incident";
  targetId: string;
  projectKey: string;
  issueType?: string;
  summary?: string;
  /** The draftId returned by draftIssue: binds creation to the exact draft a person approved. */
  draftId?: string;
  /** Must be true: the caller showed the exact issue to a person who approved it. */
  confirmed: boolean;
}

/** Drafts the issue text from verified records only. Nothing is sent. */
export async function draftIssue(ctx: ServiceContext, targetType: "payment" | "incident", targetId: string) {
  const d = await composeDraft(ctx, targetType, targetId);
  return { ...d, draftId: deterministicId("drf", targetType, targetId, d.summary, d.description) };
}

async function composeDraft(ctx: ServiceContext, targetType: "payment" | "incident", targetId: string) {
  const ws = ctx.workspaceId;
  if (targetType === "incident") {
    const inc = await ctx.repo.getIncident(ws, targetId);
    if (!inc) throw new ServiceError("not_found", `No incident ${targetId}`);
    const lead = leadingHypothesis(inc.hypotheses);
    const rejected = inc.hypotheses.filter((x) => x.status === "rejected");
    const exposure = inc.exposure.lines.filter((l) => l.category !== "potential_duplicate").map((l) => `${format(fromJSON(l))} (${l.count} payments, ${l.category.replace(/_/g, " ")})`);
    return {
      summary: `[PayoutLine] ${inc.title}`.slice(0, 250),
      description: [
        `${inc.paymentIds.length} payments affected since ${inc.onsetAt}.`,
        `Failure signature: ${inc.failureSignature}.`,
        `Exposure (per currency, never summed): ${exposure.join("; ") || "none"}.`,
        lead ? `${lead.status === "confirmed" ? "Root cause" : "Leading hypothesis"} (${hypothesisStatusText(lead)}, ${lead.strength}, score ${lead.score}): ${lead.title}.` : "No open hypothesis.",
        ...(rejected.length ? [`Rejected after review: ${rejected.map((x) => `${x.title} (by ${x.decidedBy ?? "a person"})`).join("; ")}.`] : []),
        `Next steps:\n${inc.nextSteps.map((s) => `- ${s}`).join("\n")}`,
        `PayoutLine incident id: ${inc.id}${inc.demo ? " (DEMO DATA)" : ""}`,
      ].join("\n\n"),
      demo: inc.demo,
    };
  }
  const p = await ctx.repo.getPayment(ws, targetId);
  if (!p) throw new ServiceError("not_found", `No payment ${targetId}`);
  return {
    summary: `[PayoutLine] Payment ${p.id} is ${p.state.replace(/_/g, " ")}`.slice(0, 250),
    description: [
      `State: ${p.state} — ${p.stateReason}`,
      p.originalAmount ? `Amount: ${format(fromJSON(p.originalAmount))}` : "",
      `Provider: ${p.provider}; corridor ${p.corridor ?? "unknown"}; last event ${p.lastEventAt}.`,
      `Missing stages: ${p.completeness.missingStages.join(", ") || "none"}.`,
      `PayoutLine payment id: ${p.id}${p.demo ? " (DEMO DATA)" : ""}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    demo: p.demo,
  };
}

/** Creates a Jira issue only after explicit confirmation, then records the link. */
export async function createJiraIssue(ctx: ServiceContext, req: CreateIssueRequest) {
  await requireRole(ctx, "analyst");
  if (req.confirmed !== true) throw new ServiceError("invalid", "Creating a Jira issue needs explicit confirmation (confirmed: true) after a person reviewed the draft");
  if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(req.projectKey)) throw new ServiceError("invalid", "projectKey must be a Jira project key such as OPS");
  const draft = await draftIssue(ctx, req.targetType, req.targetId);
  if (!req.draftId) throw new ServiceError("invalid", "draftId is required: create only the draft a person reviewed");
  if (req.draftId !== draft.draftId) throw new ServiceError("conflict", "The draft changed since it was reviewed (new data arrived). Show the new draft and ask again.");
  const res = await ctx.atlassian.createIssue({
    projectKey: req.projectKey,
    issueType: req.issueType?.slice(0, 60) || "Task",
    summary: (req.summary?.trim() || draft.summary).slice(0, 250),
    description: draft.description,
    labels: draft.demo ? ["payoutline", "payoutline-demo"] : ["payoutline"],
  });
  await audit(ctx, res.status === "ok" ? "jira.issue_created" : "jira.issue_create_failed", req.targetType, req.targetId, {
    projectKey: req.projectKey,
    status: res.status,
    key: res.status === "ok" ? res.data.key : undefined,
  });
  if (res.status !== "ok") return res;
  const link = await saveLink(ctx, req.targetType, req.targetId, res.data.key, res.data.url, "investigates");
  return { ...res, link };
}

async function saveLink(ctx: ServiceContext, targetType: AtlassianLink["targetType"], targetId: string, jiraKey: string, jiraUrl: string | undefined, relation: AtlassianLink["relation"]) {
  const link: AtlassianLink = {
    id: deterministicId("lnk", ctx.workspaceId, targetType, targetId, jiraKey),
    workspaceId: ctx.workspaceId,
    targetType,
    targetId,
    jiraKey,
    jiraUrl,
    createdBy: ctx.accountId,
    createdAt: ctx.now(),
    relation,
  };
  await ctx.repo.saveLink(link);
  return link;
}

/** Links an existing Jira issue after checking it exists and the user can see it. */
export async function linkJiraIssue(ctx: ServiceContext, targetType: "payment" | "incident", targetId: string, jiraKey: string) {
  await requireRole(ctx, "analyst");
  const key = jiraKey.trim().toUpperCase();
  if (!JIRA_KEY_RE.test(key)) throw new ServiceError("invalid", "Not a Jira issue key");
  const exists = targetType === "incident" ? await ctx.repo.getIncident(ctx.workspaceId, targetId) : await ctx.repo.getPayment(ctx.workspaceId, targetId);
  if (!exists) throw new ServiceError("not_found", `No ${targetType} ${targetId}`);
  const issue = await ctx.atlassian.getIssue(key);
  if (issue.status !== "ok") return issue;
  const link = await saveLink(ctx, targetType, targetId, issue.data.key, issue.data.url, "relates_to");
  await audit(ctx, "jira.linked", targetType, targetId, { jiraKey: issue.data.key });
  return { status: "ok" as const, data: { link, issue: issue.data }, source: issue.source };
}

/**
 * Operational context for an incident: linked Jira issues and their dev
 * artifacts (Teamwork Graph), plus Confluence runbooks. Each source reports
 * its own state; nothing is filled in when a source is unavailable.
 */
export async function operationalContext(ctx: ServiceContext, incidentId: string) {
  const inc = await ctx.repo.getIncident(ctx.workspaceId, incidentId);
  if (!inc) throw new ServiceError("not_found", `No incident ${incidentId}`);
  const links = await ctx.repo.listLinks(ctx.workspaceId, { targetId: incidentId });
  const keys = [...new Set([...links.map((l) => l.jiraKey), ...inc.jiraKeys])].filter((k) => !k.startsWith("DEMO-")).slice(0, 10);
  const demoKeys = inc.jiraKeys.filter((k) => k.startsWith("DEMO-"));
  const issues = await Promise.all(keys.map(async (k) => ({ key: k, issue: await ctx.atlassian.getIssue(k), artifacts: await ctx.atlassian.devArtifacts(k) })));
  const terms = [
    ...new Set([inc.suspected.find((s) => s.attribute === "provider")?.value, inc.failureSignature.split(":")[0]?.replace(/_/g, " "), "payout incident runbook"].filter(Boolean)),
  ] as string[];
  const runbooks = await ctx.atlassian.searchRunbooks(terms.join(" "), 5);
  return {
    mode: ctx.atlassian.mode,
    issues,
    demoKeys: demoKeys.map((k) => ({ key: k, note: "Synthetic issue key from the demo dataset; it does not exist on any Jira site." })),
    runbooks,
    runbookQuery: terms.join(" "),
    owner: inc.engineeringOwner,
  };
}

export async function listJiraProjects(ctx: ServiceContext) {
  return ctx.atlassian.listProjects();
}
