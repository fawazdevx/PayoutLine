import { createHash } from "node:crypto";

export function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** JSON with object keys sorted, so equal values always hash equally. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(sortValue);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortValue(x);
    }
    return out;
  }
  return v;
}

/** Short deterministic id with a readable prefix: `evt_3f2a…`. */
export function deterministicId(prefix: string, ...parts: Array<string | number | undefined>): string {
  const h = sha256(parts.map((p) => (p === undefined ? "∅" : String(p))).join("\u241f"));
  return `${prefix}_${h.slice(0, 20)}`;
}

/** Pseudonymous identifier for customer data: stable within a workspace, not reversible. */
export function pseudonymize(workspaceId: string, value: string): string {
  return `cus_${sha256(`pseudo\u241f${workspaceId}\u241f${value.trim().toLowerCase()}`).slice(0, 16)}`;
}

export function randomId(prefix: string): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return `${prefix}_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
