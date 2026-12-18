import { verifyWebhook } from "../security/webhook";
import type { ServiceContext } from "./context";
import { executeImport } from "./ingestion";
import type { SecretStore } from "./settings";

export const MAX_WEBHOOK_BYTES = 1_000_000;

export interface WebhookResponse {
  statusCode: number;
  body: string;
}

const reply = (statusCode: number, body: Record<string, unknown>): WebhookResponse => ({ statusCode, body: JSON.stringify(body) });

/**
 * Signed provider-event webhook. The signature authenticates the sender; the
 * delivery id is recorded so a replayed delivery is acknowledged without
 * being processed twice, and event ids make re-sent events idempotent.
 * Payloads are data: nothing in them is ever executed or followed.
 */
export async function handleWebhook(ctx: ServiceContext, secrets: SecretStore, headers: Record<string, string | string[] | undefined>, body: string): Promise<WebhookResponse> {
  if (Buffer.byteLength(body, "utf8") > MAX_WEBHOOK_BYTES) return reply(413, { error: "payload_too_large", limitBytes: MAX_WEBHOOK_BYTES });
  const secret = await secrets.get(ctx.workspaceId);
  if (!secret) return reply(503, { error: "not_configured", message: "An admin must generate a webhook secret in PayoutLine settings first." });
  const check = verifyWebhook(secret, headers, body, Date.parse(ctx.now()));
  if (!check.ok) return reply(check.status, { error: check.code, message: check.message });
  const fresh = await ctx.repo.recordDelivery(ctx.workspaceId, check.deliveryId, ctx.now());
  if (!fresh) return reply(200, { status: "duplicate_delivery", deliveryId: check.deliveryId, processed: false });
  try {
    const system: ServiceContext = { ...ctx, accountId: "system:webhook", isSiteAdmin: true };
    const res = await executeImport(system, { fileName: `webhook-${check.deliveryId}.json`, content: body, kind: "webhook", sourceName: "Signed webhook" });
    return reply(202, { status: "accepted", deliveryId: check.deliveryId, imported: res.job.imported, duplicates: res.job.duplicates, rejected: res.job.rejected, errors: res.job.errors.slice(0, 20) });
  } catch (e) {
    return reply(400, { error: "invalid_payload", message: e instanceof Error ? e.message : "Invalid payload" });
  }
}
