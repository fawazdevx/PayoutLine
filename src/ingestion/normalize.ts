import { deterministicId, pseudonymize, sha256, stableStringify } from "../domain/ids";
import { fromDecimalString, fromMinorString, isKnownAsset, type MoneyError, type MoneyJSON, parseRate, toJSON } from "../domain/money";
import { normalizeTimestamp, TimeError } from "../domain/time";
import { ALL_STAGES, type CanonicalEvent, type EngineeringChange, type EventStatus, type LedgerEntry, ROUTES, type RowError, type Stage } from "../domain/types";
import type { FieldMapping } from "./mapping";

/** Bumped whenever normalization rules change, so events can be re-normalized from raw. */
export const NORMALIZATION_VERSION = 1;

const STAGE_SYNONYMS: Record<string, Stage> = {
  funded: "funding",
  funding_received: "funding",
  pay_in: "funding",
  payin: "funding",
  authorisation: "authorization",
  auth: "authorization",
  ledger: "ledger_reservation",
  reservation: "ledger_reservation",
  fx: "fx_conversion",
  conversion: "fx_conversion",
  onchain_settlement: "stablecoin_settlement",
  chain_settlement: "stablecoin_settlement",
  payout: "payout_instruction",
  payout_created: "payout_instruction",
  disbursement: "payout_instruction",
  bank: "recipient_institution",
  beneficiary_bank: "recipient_institution",
  credit: "recipient_credit",
  credited: "recipient_credit",
  beneficiary_credit: "recipient_credit",
  refund: "return",
  chargeback: "reversal",
};

const STATUS_SYNONYMS: Record<string, EventStatus> = {
  initiated: "initiated",
  created: "initiated",
  new: "initiated",
  pending: "pending",
  processing: "pending",
  submitted: "pending",
  in_progress: "pending",
  succeeded: "succeeded",
  success: "succeeded",
  successful: "succeeded",
  completed: "succeeded",
  complete: "succeeded",
  settled: "succeeded",
  confirmed: "succeeded",
  paid: "succeeded",
  failed: "failed",
  failure: "failed",
  error: "failed",
  rejected: "failed",
  declined: "failed",
  reversed: "reversed",
  returned: "returned",
};

const FORMULA_START = /^[=+\-@\t\r]/;
const NUMERIC = /^-?\d+(\.\d+)?$/;

export function isFormulaLike(v: string): boolean {
  return FORMULA_START.test(v) && !NUMERIC.test(v.trim());
}

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return undefined;
    // Integers only: a float read from JSON is converted through its shortest round-trip string.
    return Number.isInteger(v) ? v.toString() : String(v);
  }
  if (typeof v === "boolean") return v ? "true" : "false";
  const s = String(v).trim();
  return s === "" ? undefined : s;
}

function limit(s: string | undefined, n: number): string | undefined {
  return s === undefined ? undefined : s.length > n ? `${s.slice(0, n)}…` : s;
}

export interface NormalizeContext {
  workspaceId: string;
  sourceName: string;
  rawEventId: string;
  rawSha256: string;
  ingestedAt: string;
  demo: boolean;
}

export type NormalizeResult<T> = { ok: true; value: T; warnings: RowError[] } | { ok: false; errors: RowError[] };

function readMoney(row: number, field: string, amount: string | undefined, currency: string | undefined, unit: FieldMapping["amountUnit"], errors: RowError[]): MoneyJSON | undefined {
  if (amount === undefined) return undefined;
  if (!currency) {
    errors.push({ row, field, code: "missing_currency", message: `${field} has no currency; an amount without its currency is not a valid monetary value` });
    return undefined;
  }
  const code = currency.toUpperCase();
  if (!isKnownAsset(code)) {
    errors.push({ row, field, code: "unknown_currency", message: `Unknown currency or asset "${currency}"` });
    return undefined;
  }
  try {
    const m = unit === "minor" ? fromMinorString(amount, code) : fromDecimalString(amount, code);
    if (m.amount < 0n) {
      errors.push({ row, field, code: "negative_amount", message: `${field} is negative; record reversals as their own events` });
      return undefined;
    }
    return toJSON(m);
  } catch (e) {
    errors.push({ row, field, code: "invalid_amount", message: (e as MoneyError).message });
    return undefined;
  }
}

function pick(values: Record<string, unknown>, mapping: FieldMapping, field: string): string | undefined {
  const col = mapping.fields[field];
  return col ? str(values[col]) : undefined;
}

function formulaWarnings(row: number, values: Record<string, unknown>): RowError[] {
  const out: RowError[] = [];
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === "string" && isFormulaLike(v)) {
      out.push({ row, field: k, level: "warning", code: "formula_like_cell", message: `Cell "${k}" starts with a formula character; it is stored as text and escaped on export` });
    }
  }
  return out;
}

export function normalizeProviderEvent(row: number, values: Record<string, unknown>, mapping: FieldMapping, ctx: NormalizeContext): NormalizeResult<CanonicalEvent> {
  const errors: RowError[] = [];
  const get = (f: string) => pick(values, mapping, f);

  const sourceEventId = limit(get("sourceEventId"), 200);
  if (!sourceEventId) errors.push({ row, field: "sourceEventId", code: "missing_field", message: "sourceEventId is required" });

  let occurredAt = "";
  const ts = get("occurredAt");
  if (!ts) errors.push({ row, field: "occurredAt", code: "missing_field", message: "occurredAt is required" });
  else {
    try {
      occurredAt = normalizeTimestamp(ts, mapping.assumeOffset);
    } catch (e) {
      errors.push({ row, field: "occurredAt", code: "invalid_timestamp", message: (e as TimeError).message });
    }
  }

  const stageRaw = get("stage")
    ?.toLowerCase()
    .replace(/[\s.-]+/g, "_");
  let stage: Stage | undefined;
  if (!stageRaw) errors.push({ row, field: "stage", code: "missing_field", message: "stage is required" });
  else {
    stage = (ALL_STAGES as readonly string[]).includes(stageRaw) ? (stageRaw as Stage) : STAGE_SYNONYMS[stageRaw];
    if (!stage) errors.push({ row, field: "stage", code: "unknown_stage", message: `Unknown stage "${stageRaw}"` });
  }

  const statusRaw = get("status")
    ?.toLowerCase()
    .replace(/[\s.-]+/g, "_");
  let status: EventStatus | undefined;
  if (!statusRaw) errors.push({ row, field: "status", code: "missing_field", message: "status is required" });
  else {
    status = STATUS_SYNONYMS[statusRaw];
    if (!status) errors.push({ row, field: "status", code: "unknown_status", message: `Unknown status "${statusRaw}"` });
  }

  const refs = {
    paymentId: limit(get("paymentId"), 128),
    endToEndRef: limit(get("endToEndRef"), 128),
    providerRef: limit(get("providerRef"), 128),
    txHash: get("txHash")?.toLowerCase(),
    ledgerRef: limit(get("ledgerRef"), 128),
  };
  if (refs.txHash && !/^(0x)?[0-9a-z]{16,128}$/i.test(refs.txHash)) {
    errors.push({ row, field: "txHash", code: "invalid_tx_hash", message: "txHash is not a valid hash" });
  }
  if (!refs.paymentId && !refs.endToEndRef && !refs.providerRef && !refs.txHash && !refs.ledgerRef) {
    errors.push({ row, code: "missing_reference", message: "At least one reference (paymentId, endToEndRef, providerRef, txHash, ledgerRef) is required" });
  }

  const provider = limit(get("provider") ?? mapping.defaultProvider, 80);
  if (!provider) errors.push({ row, field: "provider", code: "missing_field", message: "provider is required (map a column or set a default)" });

  const currency = get("currency");
  const amount = readMoney(row, "amount", get("amount"), currency, mapping.amountUnit, errors);
  const fee = readMoney(row, "fee", get("fee"), get("feeCurrency") ?? currency, mapping.amountUnit, errors);
  const counterAmount = readMoney(row, "counterAmount", get("counterAmount"), get("counterCurrency"), mapping.amountUnit, errors);

  let fxRate = get("fxRate");
  if (fxRate) {
    try {
      parseRate(fxRate);
    } catch (e) {
      errors.push({ row, field: "fxRate", code: "invalid_rate", message: (e as Error).message });
      fxRate = undefined;
    }
  }

  let attempt: number | undefined;
  const at = get("attempt");
  if (at !== undefined) {
    if (!/^\d{1,3}$/.test(at) || Number(at) < 1) errors.push({ row, field: "attempt", code: "invalid_attempt", message: "attempt must be a positive integer" });
    else attempt = Number(at);
  }

  const route = get("route") ?? mapping.defaultRoute;
  if (route && !ROUTES[route]) errors.push({ row, field: "route", code: "unknown_route", message: `Unknown route "${route}"` });

  const direction = get("direction")?.toLowerCase();
  if (direction && direction !== "outbound" && direction !== "inbound") {
    errors.push({ row, field: "direction", code: "invalid_direction", message: "direction must be outbound or inbound" });
  }

  if (errors.length > 0 || !sourceEventId || !stage || !status || !provider) return { ok: false, errors };

  const customer = get("customerId");
  const body = {
    source: ctx.sourceName,
    provider,
    sourceEventId,
    refs: Object.fromEntries(Object.entries(refs).filter(([, v]) => v !== undefined)),
    stage,
    status,
    amount,
    fee,
    counterAmount,
    fxRate,
    occurredAt,
    attempt,
    // Error codes are identifiers: anything outside a code alphabet is folded, so free text cannot pose as a code.
    errorCode:
      limit(
        get("errorCode")
          ?.replace(/\s+/g, "_")
          .replace(/[^A-Za-z0-9_.:/-]/g, ""),
        80,
      ) || undefined,
    errorMessage: limit(get("errorMessage"), 500),
    attributes: Object.fromEntries(
      Object.entries({
        corridor: limit(get("corridor"), 40),
        endpoint: limit(get("endpoint"), 160),
        webhookProcessor: limit(get("webhookProcessor"), 80),
        route,
        integrationVersion: limit(get("integrationVersion"), 40),
        network: limit(get("network"), 40),
        service: limit(get("service"), 80),
        direction: direction as "outbound" | "inbound" | undefined,
      }).filter(([, v]) => v !== undefined),
    ),
    customerRef: customer ? pseudonymize(ctx.workspaceId, customer) : undefined,
    walletAddress: limit(get("walletAddress"), 128),
    description: limit(get("description"), 1000),
  };

  const event: CanonicalEvent = {
    id: deterministicId("evt", ctx.workspaceId, ctx.sourceName, provider, sourceEventId),
    workspaceId: ctx.workspaceId,
    rawEventId: ctx.rawEventId,
    normalizationVersion: NORMALIZATION_VERSION,
    ...body,
    ingestedAt: ctx.ingestedAt,
    integrity: { rawSha256: ctx.rawSha256, canonicalSha256: sha256(stableStringify(body)) },
    demo: ctx.demo,
  };
  return { ok: true, value: event, warnings: formulaWarnings(row, values) };
}

export function normalizeLedgerEntry(row: number, values: Record<string, unknown>, mapping: FieldMapping, ctx: NormalizeContext): NormalizeResult<LedgerEntry> {
  const errors: RowError[] = [];
  const get = (f: string) => pick(values, mapping, f);
  const entryRef = limit(get("entryRef"), 128);
  const paymentRef = limit(get("paymentRef"), 128);
  const account = limit(get("account"), 80);
  for (const [f, v] of [
    ["entryRef", entryRef],
    ["paymentRef", paymentRef],
    ["account", account],
  ] as const) {
    if (!v) errors.push({ row, field: f, code: "missing_field", message: `${f} is required` });
  }
  const direction = get("direction")?.toLowerCase();
  if (direction !== "debit" && direction !== "credit") errors.push({ row, field: "direction", code: "invalid_direction", message: "direction must be debit or credit" });
  const entryType = get("entryType")?.toLowerCase();
  const types = ["reservation", "settlement", "fee", "reversal", "payout", "release"];
  if (!entryType || !types.includes(entryType)) errors.push({ row, field: "entryType", code: "invalid_entry_type", message: `entryType must be one of ${types.join(", ")}` });
  const amount = readMoney(row, "amount", get("amount"), get("currency"), mapping.amountUnit, errors);
  if (!get("amount")) errors.push({ row, field: "amount", code: "missing_field", message: "amount is required" });
  let postedAt = "";
  try {
    const p = get("postedAt");
    if (!p) throw new TimeError("postedAt is required");
    postedAt = normalizeTimestamp(p, mapping.assumeOffset);
  } catch (e) {
    errors.push({ row, field: "postedAt", code: "invalid_timestamp", message: (e as Error).message });
  }
  if (errors.length > 0 || !amount || !entryRef || !paymentRef || !account) return { ok: false, errors };
  return {
    ok: true,
    warnings: formulaWarnings(row, values),
    value: {
      id: deterministicId("led", ctx.workspaceId, ctx.sourceName, entryRef),
      workspaceId: ctx.workspaceId,
      paymentRef,
      entryRef,
      account,
      direction: direction as "debit" | "credit",
      amount,
      entryType: entryType as LedgerEntry["entryType"],
      postedAt,
      rawEventId: ctx.rawEventId,
      demo: ctx.demo,
    },
  };
}

export function normalizeEngineeringChange(row: number, values: Record<string, unknown>, mapping: FieldMapping, ctx: NormalizeContext): NormalizeResult<EngineeringChange> {
  const errors: RowError[] = [];
  const get = (f: string) => pick(values, mapping, f);
  const changeId = limit(get("changeId"), 128);
  const kind = get("kind")
    ?.toLowerCase()
    .replace(/[\s-]+/g, "_");
  const service = limit(get("service"), 80);
  const title = limit(get("title"), 300);
  if (!changeId) errors.push({ row, field: "changeId", code: "missing_field", message: "changeId is required" });
  if (!kind || !["deployment", "pull_request", "commit", "build"].includes(kind))
    errors.push({ row, field: "kind", code: "invalid_kind", message: "kind must be deployment, pull_request, commit or build" });
  if (!service) errors.push({ row, field: "service", code: "missing_field", message: "service is required" });
  if (!title) errors.push({ row, field: "title", code: "missing_field", message: "title is required" });
  let occurredAt = "";
  try {
    const p = get("occurredAt");
    if (!p) throw new TimeError("occurredAt is required");
    occurredAt = normalizeTimestamp(p, mapping.assumeOffset);
  } catch (e) {
    errors.push({ row, field: "occurredAt", code: "invalid_timestamp", message: (e as Error).message });
  }
  const url = get("url");
  if (url && !/^https:\/\/[^\s]+$/i.test(url)) errors.push({ row, field: "url", code: "invalid_url", message: "url must be an https URL" });
  const jiraKey = get("jiraKey")?.toUpperCase();
  if (jiraKey && !/^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/.test(jiraKey)) errors.push({ row, field: "jiraKey", code: "invalid_jira_key", message: "jiraKey must look like ABC-123" });
  if (errors.length > 0 || !changeId || !service || !title) return { ok: false, errors };
  return {
    ok: true,
    warnings: formulaWarnings(row, values),
    value: {
      id: deterministicId("chg", ctx.workspaceId, ctx.sourceName, changeId),
      workspaceId: ctx.workspaceId,
      kind: kind as EngineeringChange["kind"],
      service,
      version: limit(get("version"), 40),
      title,
      occurredAt,
      url,
      jiraKey,
      author: limit(get("author"), 80),
      origin: ctx.demo ? "demo" : "import",
      demo: ctx.demo,
    },
  };
}
