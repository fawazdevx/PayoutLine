import { z } from "zod";
import { MAX_FILE_BYTES } from "../ingestion/parse";
import { createJiraIssue, draftIssue, linkJiraIssue, listJiraProjects, operationalContext } from "../services/atlassian";
import { type ServiceContext, ServiceError } from "../services/context";
import { resetDemo, seedDemo } from "../services/demo";
import { decideHypothesis, setFindingStatus, setIncidentStatus } from "../services/incidents";
import { executeImport, previewImport, reprocessRaw } from "../services/ingestion";
import { rebuild } from "../services/pipeline";
import { auditTrail, commandCenter, graphFor, importHistory, incidentDetail, listFindings, listIncidents, paymentDetail, searchPayments } from "../services/queries";
import { generateReport, getReport, listReports } from "../services/reports";
import { listPeople, rerunReconciliation, rotateWebhookSecret, type SecretStore, searchPeople, setPersonRole, updateSettings, viewSettings } from "../services/settings";

const id = z.string().min(1).max(200);
const kind = z.enum(["provider_events", "ledger", "engineering"]);
const mapping = z
  .object({
    fields: z.record(z.string().max(100), z.string().max(200)),
    amountUnit: z.enum(["major", "minor"]),
    assumeOffset: z
      .string()
      .regex(/^[+-]\d{2}:\d{2}$|^Z$/)
      .optional(),
    defaultProvider: z.string().max(100).optional(),
    defaultRoute: z.string().max(50).optional(),
  })
  .optional();
const file = { fileName: z.string().min(1).max(200), content: z.string().max(MAX_FILE_BYTES), kind };
const role = z.enum(["viewer", "analyst", "admin"]);

export interface HandlerDeps {
  secrets: SecretStore;
}

// biome-ignore lint/suspicious/noExplicitAny: each handler has its own schema type
type Handler = { schema: z.ZodType<any>; run: (ctx: ServiceContext, input: any, deps: HandlerDeps) => Promise<unknown> };

const h = <S extends z.ZodTypeAny>(schema: S, run: (ctx: ServiceContext, input: z.infer<S>, deps: HandlerDeps) => Promise<unknown>): Handler => ({ schema, run });
const none = z.object({}).passthrough();

/** Every resolver the UI calls. Identity and workspace come from the context, never from input. */
export const HANDLERS: Record<string, Handler> = {
  commandCenter: h(none, (ctx) => commandCenter(ctx)),
  searchPayments: h(
    z.object({
      text: z.string().max(200).optional(),
      provider: z.string().max(100).optional(),
      currency: z.string().max(10).optional(),
      network: z.string().max(100).optional(),
      corridor: z.string().max(50).optional(),
      states: z
        .array(z.enum(["completed", "in_flight", "stuck", "failed", "partially_completed", "reversed", "returned", "unverified"]))
        .max(8)
        .optional(),
      incidentId: z.string().max(200).optional(),
      jiraKey: z.string().max(40).optional(),
      from: z.string().max(40).optional(),
      to: z.string().max(40).optional(),
      sort: z.enum(["lastEventAt", "firstEventAt", "amount", "state", "provider", "id"]).optional(),
      dir: z.enum(["asc", "desc"]).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      offset: z.number().int().min(0).optional(),
    }),
    (ctx, q) => searchPayments(ctx, q),
  ),
  paymentDetail: h(z.object({ id }), (ctx, i) => paymentDetail(ctx, i.id)),
  listFindings: h(
    z.object({
      paymentId: z.string().max(200).optional(),
      ruleId: z.string().max(60).optional(),
      severity: z.enum(["critical", "high", "medium", "low", "info"]).optional(),
      status: z.enum(["open", "acknowledged", "resolved"]).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      offset: z.number().int().min(0).optional(),
    }),
    // biome-ignore lint/suspicious/noExplicitAny: ruleId is checked by the repository filter
    (ctx, q) => listFindings(ctx, q as any),
  ),
  setFindingStatus: h(z.object({ id, status: z.enum(["open", "acknowledged", "resolved"]) }), (ctx, i) => setFindingStatus(ctx, i.id, i.status)),
  rerunReconciliation: h(none, (ctx) => rerunReconciliation(ctx)),
  listIncidents: h(none, (ctx) => listIncidents(ctx)),
  incidentDetail: h(z.object({ id }), (ctx, i) => incidentDetail(ctx, i.id)),
  setIncidentStatus: h(z.object({ id, status: z.enum(["open", "investigating", "mitigated", "resolved"]), note: z.string().max(2000).optional() }), (ctx, i) =>
    setIncidentStatus(ctx, i.id, i.status, i.note),
  ),
  decideHypothesis: h(z.object({ incidentId: id, hypothesisId: id, status: z.enum(["hypothesis", "confirmed", "rejected"]), note: z.string().max(2000).optional() }), (ctx, i) =>
    decideHypothesis(ctx, i.incidentId, i.hypothesisId, i.status, i.note),
  ),
  operationalContext: h(z.object({ id }), (ctx, i) => operationalContext(ctx, i.id)),
  graph: h(z.object({ kind: z.enum(["payment", "incident"]), id }), (ctx, i) => graphFor(ctx, i.kind, i.id)),
  previewImport: h(z.object({ ...file, sourceName: z.string().max(120).optional(), mapping }), (ctx, i) => previewImport(ctx, i)),
  executeImport: h(z.object({ ...file, sourceName: z.string().min(1).max(120), mapping }), (ctx, i) => executeImport(ctx, i)),
  reprocessImport: h(z.object({ jobId: id }), (ctx, i) => reprocessRaw(ctx, i.jobId)),
  importHistory: h(none, (ctx) => importHistory(ctx)),
  rebuild: h(none, async (ctx) => {
    const { requireRole } = await import("../services/context");
    const { audit } = await import("../services/context");
    await requireRole(ctx, "analyst");
    const summary = await rebuild(ctx, { reason: "manual", triggeredBy: ctx.accountId });
    await audit(ctx, "analysis.rebuilt", "workspace", ctx.workspaceId, { runId: summary.runId, payments: summary.payments, findings: summary.findings, incidents: summary.incidents });
    return summary;
  }),
  generateReport: h(z.object({ type: z.enum(["payment", "incident", "reconciliation", "provider", "exposure", "operations"]), scope: z.string().max(200).optional() }), (ctx, i) =>
    generateReport(ctx, i.type, i.scope),
  ),
  getReport: h(z.object({ id, as: z.enum(["json", "markdown", "csv"]).optional() }), (ctx, i) => getReport(ctx, i.id, i.as)),
  listReports: h(none, (ctx) => listReports(ctx)),
  draftIssue: h(z.object({ targetType: z.enum(["payment", "incident"]), targetId: id }), (ctx, i) => draftIssue(ctx, i.targetType, i.targetId)),
  createJiraIssue: h(
    z.object({
      targetType: z.enum(["payment", "incident"]),
      targetId: id,
      projectKey: z.string().max(20),
      issueType: z.string().max(60).optional(),
      summary: z.string().max(250).optional(),
      draftId: z.string().max(80),
      confirmed: z.boolean(),
    }),
    (ctx, i) => createJiraIssue(ctx, i),
  ),
  linkJiraIssue: h(z.object({ targetType: z.enum(["payment", "incident"]), targetId: id, jiraKey: z.string().max(40) }), (ctx, i) => linkJiraIssue(ctx, i.targetType, i.targetId, i.jiraKey)),
  listJiraProjects: h(none, (ctx) => listJiraProjects(ctx)),
  auditTrail: h(z.object({ limit: z.number().int().min(1).max(1000).optional() }), (ctx, i) => auditTrail(ctx, i.limit)),
  settings: h(none, (ctx, _i, d) => viewSettings(ctx, d.secrets)),
  updateSettings: h(
    z.object({
      recon: z
        .object({
          fxToleranceBps: z.number().int(),
          feeToleranceMinor: z.number().int(),
          staleAfterMinutes: z.number().int(),
          confirmationWindowMinutes: z.number().int(),
          duplicateWindowMinutes: z.number().int(),
          feeSchedules: z.record(z.string().max(100), z.object({ bps: z.number().int(), fixedMinor: z.number().int() })),
          disabledRules: z.array(z.string().max(60)).max(14),
        })
        .partial()
        .optional(),
      defaultRole: role.optional(),
      maskCustomerData: z.boolean().optional(),
      retentionDays: z.number().int().optional(),
    }),
    // biome-ignore lint/suspicious/noExplicitAny: rule ids validated in the service
    (ctx, i) => updateSettings(ctx, i as any),
  ),
  rotateWebhookSecret: h(none, (ctx, _i, d) => rotateWebhookSecret(ctx, d.secrets)),
  listPeople: h(none, (ctx) => listPeople(ctx)),
  searchPeople: h(z.object({ query: z.string().max(100) }), (ctx, i) => searchPeople(ctx, i.query)),
  setPersonRole: h(z.object({ accountId: z.string().max(128), role: role.nullable() }), (ctx, i) => setPersonRole(ctx, i.accountId, i.role)),
  seedDemo: h(none, (ctx) => seedDemo(ctx)),
  resetDemo: h(z.object({ reseed: z.boolean() }), (ctx, i) => resetDemo(ctx, i)),
};

export type ApiResult = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; issues?: unknown } };

/** Runs a handler with validation and error mapping; never throws. */
export async function invoke(name: string, payload: unknown, ctx: ServiceContext, deps: HandlerDeps): Promise<ApiResult> {
  const handler = HANDLERS[name];
  if (!handler) return { ok: false, error: { code: "not_found", message: `Unknown operation ${name}` } };
  const parsed = handler.schema.safeParse(payload ?? {});
  if (!parsed.success)
    return { ok: false, error: { code: "invalid", message: "Invalid input", issues: parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), message: i.message })) } };
  try {
    return { ok: true, data: await handler.run(ctx, parsed.data, deps) };
  } catch (e) {
    if (e instanceof ServiceError) return { ok: false, error: { code: e.code, message: e.message } };
    // Unexpected errors are logged server-side; the client gets no internals.
    console.error(`[payoutline] ${name} failed`, e instanceof Error ? e.stack : e);
    return { ok: false, error: { code: "internal", message: "Something went wrong. The error was logged." } };
  }
}

/**
 * Runs a whole resolver call, context building included, so a failure before
 * `invoke` (site, user, migrations) is still logged with its operation name
 * and the client still gets no internals.
 */
export async function guardedCall(name: string, run: () => Promise<ApiResult>): Promise<ApiResult> {
  try {
    return await run();
  } catch (e) {
    console.error(`[payoutline] ${name} context failed`, e instanceof Error ? e.stack : e);
    return { ok: false, error: { code: "internal", message: "Something went wrong. The error was logged." } };
  }
}
