import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-payoutline-signature";
export const TIMESTAMP_HEADER = "x-payoutline-timestamp";
export const DELIVERY_HEADER = "x-payoutline-delivery";
export const MAX_SKEW_SECONDS = 300;

export type WebhookCheck = { ok: true; deliveryId: string } | { ok: false; status: 400 | 401 | 409; code: "missing_header" | "bad_timestamp" | "stale" | "bad_signature" | "replay"; message: string };

/**
 * HMAC-SHA256 over `${timestamp}.${deliveryId}.${body}`, hex, sent as `v1=<hex>`.
 * The delivery id is signed so a captured request cannot be replayed under a new one.
 */
export function signWebhook(secret: string, timestamp: string, deliveryId: string, body: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${deliveryId}.${body}`).digest("hex")}`;
}

function header(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  const v = key ? headers[key] : undefined;
  return Array.isArray(v) ? v[0] : v;
}

/**
 * Verifies signature and freshness. Replay is checked by the caller with the
 * returned delivery id (it needs storage). Comparison is constant-time.
 */
export function verifyWebhook(secret: string, headers: Record<string, string | string[] | undefined>, body: string, nowMs: number): WebhookCheck {
  const sig = header(headers, SIGNATURE_HEADER);
  const ts = header(headers, TIMESTAMP_HEADER);
  const delivery = header(headers, DELIVERY_HEADER);
  if (!sig || !ts || !delivery) return { ok: false, status: 400, code: "missing_header", message: `Required headers: ${SIGNATURE_HEADER}, ${TIMESTAMP_HEADER}, ${DELIVERY_HEADER}` };
  if (!/^\d{9,11}$/.test(ts)) return { ok: false, status: 400, code: "bad_timestamp", message: "Timestamp must be Unix seconds" };
  if (Math.abs(nowMs / 1000 - Number(ts)) > MAX_SKEW_SECONDS) return { ok: false, status: 401, code: "stale", message: `Timestamp outside the ${MAX_SKEW_SECONDS}s window` };
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(delivery)) return { ok: false, status: 400, code: "missing_header", message: "Delivery id must be 8–128 safe characters" };
  const expected = Buffer.from(signWebhook(secret, ts, delivery, body));
  const got = Buffer.from(sig);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return { ok: false, status: 401, code: "bad_signature", message: "Signature does not match" };
  return { ok: true, deliveryId: delivery };
}
