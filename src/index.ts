/**
 * Forge entry point. Every function here is a thin adapter: it builds the
 * service context from the platform's invocation context and hands off to
 * the same handlers the tests and local harness use.
 */
import Resolver from "@forge/resolver";
import { runAction } from "./actions";
import { guardedCall, HANDLERS, invoke } from "./api/handlers";
import { contextFrom, type ForgeInvocationContext, forgeSecrets } from "./forge/context";
import { handleWebhook } from "./services/webhooks";
import { runMigrations } from "./storage/forgeSql";

const resolver = new Resolver();
for (const name of Object.keys(HANDLERS)) {
  resolver.define(name, (req) =>
    guardedCall(name, async () => {
      const ctx = await contextFrom(req.context as ForgeInvocationContext, { asUser: true });
      return invoke(name, req.payload, ctx, { secrets: forgeSecrets });
    }),
  );
}
export const handler = resolver.getDefinitions();

/** Rovo action adapters: `(payload, context)`; inputs are top-level payload fields. */
function action(name: string) {
  return async (payload: Record<string, unknown>, context?: ForgeInvocationContext) => {
    // Rovo passes the user in the second argument and site details in payload.context; merge both.
    const c: ForgeInvocationContext = { ...((payload as { context?: ForgeInvocationContext }).context ?? {}), ...(context ?? {}) };
    const ctx = await contextFrom(c, { asUser: true });
    const { context: _drop, ...inputs } = payload as Record<string, unknown> & { context?: unknown };
    return runAction(name, ctx, inputs);
  };
}

export const searchPaymentsAction = action("searchPayments");
export const investigatePaymentAction = action("investigatePayment");
export const reconstructLifecycleAction = action("reconstructLifecycle");
export const inspectIncidentAction = action("inspectIncident");
export const analyzeCohortAction = action("analyzeCohort");
export const findDuplicatesAction = action("findDuplicates");
export const runReconciliationAction = action("runReconciliation");
export const retrieveEvidenceAction = action("retrieveEvidence");
export const providerPerformanceAction = action("providerPerformance");
export const engineeringContextAction = action("engineeringContext");
export const findRunbooksAction = action("findRunbooks");
export const generateReportAction = action("generateReport");
export const draftJiraIssueAction = action("draftJiraIssue");
export const createJiraIssueAction = action("createJiraIssue");

interface WebTriggerRequest {
  body?: string;
  headers?: Record<string, string[]>;
}

/** Signed provider webhook. No user context exists here; the HMAC signature authenticates the sender. */
export async function webhook(req: WebTriggerRequest, context: ForgeInvocationContext) {
  try {
    const ctx = await contextFrom(context, { asUser: false });
    const res = await handleWebhook(ctx, forgeSecrets, req.headers ?? {}, req.body ?? "");
    return { statusCode: res.statusCode, headers: { "Content-Type": ["application/json"] }, body: res.body };
  } catch (e) {
    console.error("[payoutline] webhook failed", e instanceof Error ? e.stack : e);
    return { statusCode: 500, headers: { "Content-Type": ["application/json"] }, body: JSON.stringify({ error: "internal" }) };
  }
}

/** Runs schema migrations on install and upgrade (also run lazily before first use). */
export async function migrate() {
  await runMigrations();
}
