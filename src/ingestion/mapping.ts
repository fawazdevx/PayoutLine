import type { DataSource } from "../domain/types";

/** Canonical fields an import can map to, per dataset kind. */
export const CANONICAL_FIELDS: Record<DataSource["kind"], Array<{ field: string; required: boolean; help: string }>> = {
  provider_events: [
    { field: "sourceEventId", required: true, help: "Unique id of the event at its source (webhook id, row id)" },
    { field: "occurredAt", required: true, help: "When the event happened at the provider (with timezone)" },
    { field: "stage", required: true, help: "Lifecycle stage, e.g. funding, fx_conversion, payout_instruction" },
    { field: "status", required: true, help: "initiated, pending, succeeded, failed, reversed or returned" },
    { field: "provider", required: false, help: "Provider name (defaults to the data source's provider)" },
    { field: "paymentId", required: false, help: "Your internal payment id" },
    { field: "endToEndRef", required: false, help: "End-to-end reference shared across systems" },
    { field: "providerRef", required: false, help: "The provider's own reference" },
    { field: "txHash", required: false, help: "Blockchain transaction hash" },
    { field: "ledgerRef", required: false, help: "Internal ledger reference" },
    { field: "amount", required: false, help: "Amount (major units unless the mapping says minor)" },
    { field: "currency", required: false, help: "ISO 4217 code or token symbol for amount" },
    { field: "fee", required: false, help: "Fee charged on this event" },
    { field: "feeCurrency", required: false, help: "Currency of the fee (defaults to currency)" },
    { field: "counterAmount", required: false, help: "Converted amount for FX events" },
    { field: "counterCurrency", required: false, help: "Currency of the converted amount" },
    { field: "fxRate", required: false, help: "Rate applied: counter units per one source unit" },
    { field: "attempt", required: false, help: "Attempt number for retries" },
    { field: "errorCode", required: false, help: "Provider error code" },
    { field: "errorMessage", required: false, help: "Provider error message (treated as untrusted text)" },
    { field: "corridor", required: false, help: "Payout corridor, e.g. US-NG" },
    { field: "endpoint", required: false, help: "Provider API endpoint used" },
    { field: "webhookProcessor", required: false, help: "Service and version that processed the webhook" },
    { field: "route", required: false, help: "fiat_payout, stablecoin_payout or domestic_payout" },
    { field: "integrationVersion", required: false, help: "Version of the provider integration" },
    { field: "network", required: false, help: "Rail or chain, e.g. NIP, GhIPSS, Solana" },
    { field: "service", required: false, help: "Internal service that emitted or processed the event" },
    { field: "direction", required: false, help: "outbound or inbound" },
    { field: "customerId", required: false, help: "Customer identifier (pseudonymized at import)" },
    { field: "walletAddress", required: false, help: "Wallet address where relevant" },
    { field: "description", required: false, help: "Free-text description (untrusted)" },
  ],
  ledger: [
    { field: "entryRef", required: true, help: "Ledger entry id" },
    { field: "paymentRef", required: true, help: "Payment id or reference this entry belongs to" },
    { field: "account", required: true, help: "Ledger account" },
    { field: "direction", required: true, help: "debit or credit" },
    { field: "amount", required: true, help: "Amount (major units unless the mapping says minor)" },
    { field: "currency", required: true, help: "Currency or token" },
    { field: "entryType", required: true, help: "reservation, settlement, fee, reversal, payout or release" },
    { field: "postedAt", required: true, help: "When the entry was posted (with timezone)" },
  ],
  engineering: [
    { field: "changeId", required: true, help: "Deployment, PR, commit or build id" },
    { field: "kind", required: true, help: "deployment, pull_request, commit or build" },
    { field: "service", required: true, help: "Service affected" },
    { field: "title", required: true, help: "Title or summary" },
    { field: "occurredAt", required: true, help: "When it happened (with timezone)" },
    { field: "version", required: false, help: "Version deployed" },
    { field: "url", required: false, help: "Link to the source record" },
    { field: "jiraKey", required: false, help: "Related Jira issue key" },
    { field: "author", required: false, help: "Author or owner" },
  ],
  webhook: [],
};
CANONICAL_FIELDS.webhook = CANONICAL_FIELDS.provider_events;

export interface FieldMapping {
  kind: DataSource["kind"];
  /** canonical field → source column */
  fields: Record<string, string>;
  amountUnit: "major" | "minor";
  /** Offset applied to timestamps that carry none, e.g. "+01:00". Absent = such rows are rejected. */
  assumeOffset?: string;
  defaultProvider?: string;
  defaultRoute?: string;
}

const SYNONYMS: Record<string, string[]> = {
  sourceEventId: ["event_id", "eventid", "id", "webhook_id", "source_event_id", "event"],
  occurredAt: ["occurred_at", "timestamp", "event_time", "created_at", "time", "occurred"],
  stage: ["stage", "leg", "step", "event_stage"],
  status: ["status", "state", "event_status"],
  provider: ["provider", "psp", "processor", "partner"],
  paymentId: ["payment_id", "paymentid", "transfer_id", "payment"],
  endToEndRef: ["end_to_end_ref", "e2e_ref", "e2e", "end_to_end_id", "uetr"],
  providerRef: ["provider_ref", "provider_reference", "external_id", "psp_reference", "reference"],
  txHash: ["tx_hash", "transaction_hash", "hash", "txid"],
  ledgerRef: ["ledger_ref", "ledger_reference", "journal_id"],
  amount: ["amount", "value", "amount.value"],
  currency: ["currency", "ccy", "asset", "amount.currency"],
  fee: ["fee", "fee_amount"],
  feeCurrency: ["fee_currency"],
  counterAmount: ["counter_amount", "converted_amount", "target_amount", "destination_amount"],
  counterCurrency: ["counter_currency", "target_currency", "destination_currency"],
  fxRate: ["fx_rate", "rate", "exchange_rate"],
  attempt: ["attempt", "retry", "attempt_number"],
  errorCode: ["error_code", "failure_code", "reason_code"],
  errorMessage: ["error_message", "failure_reason", "reason"],
  corridor: ["corridor"],
  endpoint: ["endpoint", "api_endpoint"],
  webhookProcessor: ["webhook_processor", "processor_version", "consumer"],
  route: ["route", "payment_route"],
  integrationVersion: ["integration_version", "api_version"],
  network: ["network", "rail", "chain"],
  service: ["service", "emitting_service"],
  direction: ["direction"],
  customerId: ["customer_id", "customer", "user_id", "sender_id"],
  walletAddress: ["wallet_address", "wallet", "address"],
  description: ["description", "memo", "narration", "note"],
  entryRef: ["entry_ref", "entry_id", "journal_entry_id"],
  paymentRef: ["payment_ref", "payment_id", "payment_reference"],
  account: ["account", "ledger_account"],
  entryType: ["entry_type", "type"],
  postedAt: ["posted_at", "booked_at", "timestamp"],
  changeId: ["change_id", "id", "deployment_id", "sha"],
  kind: ["kind", "type"],
  title: ["title", "summary", "name"],
  version: ["version", "release"],
  url: ["url", "link"],
  jiraKey: ["jira_key", "issue_key", "jira"],
  author: ["author", "owner"],
};

function norm(s: string): string {
  return s.toLowerCase().replace(/[\s-]+/g, "_");
}

/** Suggests a mapping from column names. Every suggestion is shown for review before import. */
export function suggestMapping(kind: DataSource["kind"], columns: string[]): FieldMapping {
  const byNorm = new Map(columns.map((c) => [norm(c), c]));
  const fields: Record<string, string> = {};
  const used = new Set<string>();
  for (const { field } of CANONICAL_FIELDS[kind]) {
    const candidates = [norm(field), ...(SYNONYMS[field] ?? [])];
    for (const cand of candidates) {
      const col = byNorm.get(norm(cand));
      if (col && !used.has(col)) {
        fields[field] = col;
        used.add(col);
        break;
      }
    }
  }
  return { kind, fields, amountUnit: "major" };
}

export function missingRequired(mapping: FieldMapping): string[] {
  return CANONICAL_FIELDS[mapping.kind].filter((f) => f.required && !mapping.fields[f.field]).map((f) => f.field);
}
