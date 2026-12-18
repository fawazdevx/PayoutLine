import type { MoneyJSON } from "../../domain/money";
import type { LedgerEntry, Payment, ReconciliationConfig, ReconciliationFinding, RuleId, Severity } from "../../domain/types";

export interface RuleContext {
  payment: Payment;
  /** Ledger entries resolved to this payment. */
  ledger: LedgerEntry[];
  /** False when the workspace has no ledger data at all: ledger rules then stay silent instead of guessing. */
  ledgerAvailable: boolean;
  config: ReconciliationConfig;
  asOf: string;
}

export interface FindingDraft {
  /** Distinguishes several findings of one rule on one payment; part of the deterministic id. */
  key: string;
  title: string;
  severity: Severity;
  expected: string;
  observed: string;
  difference?: string;
  differenceAmount?: MoneyJSON;
  sourceRecordIds: string[];
  explanation: string;
}

export interface ReconciliationRule {
  id: RuleId;
  name: string;
  description: string;
  determinism: ReconciliationFinding["determinism"];
  procedure: string[];
  evaluate(ctx: RuleContext): FindingDraft[];
}

export function eventsOf(p: Payment, pred: (e: Payment["events"][number]) => boolean): string[] {
  return p.events.filter((e) => !e.duplicateOf && pred(e)).map((e) => e.eventId);
}
