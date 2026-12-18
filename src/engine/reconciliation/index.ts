import { deterministicId, sha256, stableStringify } from "../../domain/ids";
import type { LedgerEntry, Payment, ReconciliationConfig, ReconciliationFinding, ReconciliationRun, RuleId, Severity } from "../../domain/types";
import type { ReconciliationRule } from "./rule";
import { amountMismatch } from "./rules/amountMismatch";
import { brokenRelationship } from "./rules/brokenRelationship";
import { duplicateEvent } from "./rules/duplicateEvent";
import { duplicateSettlement } from "./rules/duplicateSettlement";
import { feeDiscrepancy } from "./rules/feeDiscrepancy";
import { fxDiscrepancy } from "./rules/fxDiscrepancy";
import { inconsistentProviderRef } from "./rules/inconsistentProviderRef";
import { ledgerInconsistency } from "./rules/ledgerInconsistency";
import { missingConfirmation } from "./rules/missingConfirmation";
import { missingLeg } from "./rules/missingLeg";
import { partialSettlement } from "./rules/partialSettlement";
import { reversedPayment } from "./rules/reversedPayment";
import { staleState } from "./rules/staleState";
import { unexpectedTransition } from "./rules/unexpectedTransition";

export const RULES: readonly ReconciliationRule[] = [
  missingLeg,
  duplicateEvent,
  duplicateSettlement,
  amountMismatch,
  fxDiscrepancy,
  feeDiscrepancy,
  missingConfirmation,
  staleState,
  inconsistentProviderRef,
  partialSettlement,
  reversedPayment,
  ledgerInconsistency,
  unexpectedTransition,
  brokenRelationship,
];

export function ruleById(id: RuleId): ReconciliationRule | undefined {
  return RULES.find((r) => r.id === id);
}

/** Maps every reference a ledger entry may use to the payment it belongs to. */
export function indexLedger(payments: Payment[], ledger: LedgerEntry[]): Map<string, LedgerEntry[]> {
  const refToPayment = new Map<string, string>();
  for (const p of payments) {
    for (const r of [p.id, ...p.refs.paymentIds, ...p.refs.endToEndRefs, ...p.refs.providerRefs, ...p.refs.ledgerRefs]) {
      if (!refToPayment.has(r)) refToPayment.set(r, p.id);
    }
  }
  const out = new Map<string, LedgerEntry[]>();
  for (const l of ledger) {
    const pid = refToPayment.get(l.paymentRef);
    if (!pid) continue;
    const list = out.get(pid);
    if (list) list.push(l);
    else out.set(pid, [l]);
  }
  for (const list of out.values()) list.sort((a, b) => (a.postedAt !== b.postedAt ? (a.postedAt < b.postedAt ? -1 : 1) : a.id < b.id ? -1 : 1));
  return out;
}

export interface RunInput {
  workspaceId: string;
  payments: Payment[];
  ledger: LedgerEntry[];
  config: ReconciliationConfig;
  asOf: string;
  /** Per-payment evaluation time; defaults to asOf (a pinned demo clock applies only to demo payments). */
  asOfFor?: (p: Payment) => string;
  now: string;
  triggeredBy: string;
  scope?: string[];
}

export function inputDigest(payments: Payment[], ledger: LedgerEntry[], config: ReconciliationConfig, asOf: string): string {
  return sha256(
    stableStringify({
      asOf,
      config,
      payments: payments.map((p) => [p.id, p.events.map((e) => e.integrity.canonicalSha256)]),
      ledger: ledger.map((l) => l.id).sort(),
    }),
  );
}

/**
 * Runs every enabled rule over every payment in scope. The output is a pure
 * function of the input: finding ids exclude the run id and time, so a rerun
 * over the same data yields the same finding set.
 */
export function runReconciliation(input: RunInput): { run: ReconciliationRun; findings: ReconciliationFinding[] } {
  const { workspaceId, config, asOf, now } = input;
  const scoped = input.scope ? input.payments.filter((p) => input.scope?.includes(p.id)) : input.payments;
  const ledgerIndex = indexLedger(input.payments, input.ledger);
  const ledgerAvailable = input.ledger.length > 0;
  const digest = inputDigest(scoped, input.ledger, config, asOf);
  const runId = deterministicId("run", workspaceId, digest, now);
  const enabled = RULES.filter((r) => !config.disabledRules.includes(r.id));
  const findings: ReconciliationFinding[] = [];

  for (const payment of scoped) {
    const ctx = { payment, ledger: ledgerIndex.get(payment.id) ?? [], ledgerAvailable, config, asOf: input.asOfFor?.(payment) ?? asOf };
    for (const rule of enabled) {
      for (const d of rule.evaluate(ctx)) {
        findings.push({
          id: deterministicId("fnd", workspaceId, rule.id, payment.id, d.key),
          workspaceId,
          runId,
          paymentId: payment.id,
          ruleId: rule.id,
          title: d.title,
          severity: d.severity,
          expected: d.expected,
          observed: d.observed,
          difference: d.difference,
          differenceAmount: d.differenceAmount,
          sourceRecordIds: [...new Set(d.sourceRecordIds)].sort(),
          detectedAt: now,
          determinism: rule.determinism,
          explanation: d.explanation,
          procedure: rule.procedure,
          status: "open",
          demo: payment.demo,
        });
      }
    }
  }
  findings.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const bySeverity: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  const byRule: Partial<Record<RuleId, number>> = {};
  for (const f of findings) {
    bySeverity[f.severity]++;
    byRule[f.ruleId] = (byRule[f.ruleId] ?? 0) + 1;
  }
  const run: ReconciliationRun = {
    id: runId,
    workspaceId,
    startedAt: now,
    completedAt: now,
    asOf,
    config,
    scope: input.scope ? { paymentIds: input.scope, all: false } : { all: true },
    paymentsEvaluated: scoped.length,
    findingsCount: findings.length,
    bySeverity,
    byRule,
    triggeredBy: input.triggeredBy,
    inputDigest: digest,
  };
  return { run, findings };
}
