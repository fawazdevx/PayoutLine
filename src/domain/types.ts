import type { MoneyJSON } from "./money";

/** Installation-scoped tenant key. In Forge this is the installation's cloud id + environment. */
export type WorkspaceId = string;

/* ------------------------------------------------------------ lifecycle -- */

export const MAIN_STAGES = [
  "funding",
  "authorization",
  "ledger_reservation",
  "fx_conversion",
  "stablecoin_settlement",
  "payout_instruction",
  "recipient_institution",
  "recipient_credit",
] as const;

export const AUX_STAGES = ["reversal", "return", "fee"] as const;

export type MainStage = (typeof MAIN_STAGES)[number];
export type AuxStage = (typeof AUX_STAGES)[number];
export type Stage = MainStage | AuxStage;
export const ALL_STAGES: readonly Stage[] = [...MAIN_STAGES, ...AUX_STAGES];

export const STAGE_LABEL: Record<Stage, string> = {
  funding: "Customer funding",
  authorization: "Payment authorization",
  ledger_reservation: "Ledger reservation",
  fx_conversion: "FX conversion",
  stablecoin_settlement: "Stablecoin settlement",
  payout_instruction: "Local payout instruction",
  recipient_institution: "Recipient institution",
  recipient_credit: "Recipient credit confirmation",
  reversal: "Reversal",
  return: "Return",
  fee: "Fee",
};

export function stageIndex(s: Stage): number {
  const i = (MAIN_STAGES as readonly string[]).indexOf(s);
  return i === -1 ? MAIN_STAGES.length + (AUX_STAGES as readonly string[]).indexOf(s) : i;
}

export const EVENT_STATUSES = ["initiated", "pending", "succeeded", "failed", "reversed", "returned"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

/** Routes define which stages a payment is expected to pass through. */
export const ROUTES: Record<string, { label: string; stages: MainStage[] }> = {
  fiat_payout: {
    label: "Fiat cross-border payout",
    stages: [
      "funding",
      "authorization",
      "ledger_reservation",
      "fx_conversion",
      "payout_instruction",
      "recipient_institution",
      "recipient_credit",
    ],
  },
  stablecoin_payout: {
    label: "Stablecoin-settled payout",
    stages: [
      "funding",
      "authorization",
      "ledger_reservation",
      "fx_conversion",
      "stablecoin_settlement",
      "payout_instruction",
      "recipient_institution",
      "recipient_credit",
    ],
  },
  domestic_payout: {
    label: "Domestic payout",
    stages: ["funding", "authorization", "ledger_reservation", "payout_instruction", "recipient_credit"],
  },
};

export const DEFAULT_ROUTE = "fiat_payout";

/* -------------------------------------------------------------- records -- */

export type DataFormat = "csv" | "json" | "jsonl" | "webhook" | "demo";

export interface DataSource {
  id: string;
  workspaceId: WorkspaceId;
  name: string;
  kind: "provider_events" | "ledger" | "engineering" | "webhook";
  provider?: string;
  /** "synthetic" sources are demo data and are always labelled so. */
  connection: "file_import" | "webhook" | "synthetic" | "adapter";
  status: "active" | "disabled";
  createdAt: string;
  demo: boolean;
}

export interface ImportJob {
  id: string;
  workspaceId: WorkspaceId;
  sourceId: string;
  fileName: string;
  format: DataFormat;
  kind: DataSource["kind"];
  status: "previewed" | "completed" | "failed";
  totalRows: number;
  imported: number;
  duplicates: number;
  rejected: number;
  errors: RowError[];
  /** Mapping used, kept so raw rows can be re-normalized later. */
  mapping?: { fields: Record<string, string>; amountUnit: "major" | "minor"; assumeOffset?: string; defaultProvider?: string; defaultRoute?: string };
  createdBy: string;
  createdAt: string;
  completedAt?: string;
  demo: boolean;
}

export interface RowError {
  row: number;
  level?: "error" | "warning";
  field?: string;
  code: string;
  message: string;
}

/** Exactly what arrived, never modified. */
export interface RawEvent {
  id: string;
  workspaceId: WorkspaceId;
  sourceId: string;
  importJobId?: string;
  format: DataFormat;
  /** The record exactly as received (CSV line, JSON text). */
  payload: string;
  /** Parsed field values kept for reprocessing when normalization rules change. */
  fields?: Record<string, unknown>;
  /** sha256 of payload. */
  sha256: string;
  /** Whether the row normalized; rejected rows are kept so they can be reprocessed. */
  accepted: boolean;
  receivedAt: string;
  demo: boolean;
}

export interface EventRefs {
  paymentId?: string;
  endToEndRef?: string;
  providerRef?: string;
  txHash?: string;
  ledgerRef?: string;
}

export interface EventAttributes {
  corridor?: string;
  endpoint?: string;
  webhookProcessor?: string;
  route?: string;
  integrationVersion?: string;
  network?: string;
  service?: string;
  direction?: "outbound" | "inbound";
}

export interface CanonicalEvent {
  /** Deterministic: hash(workspace, source, sourceEventId). */
  id: string;
  workspaceId: WorkspaceId;
  rawEventId: string;
  normalizationVersion: number;
  source: string;
  provider: string;
  sourceEventId: string;
  refs: EventRefs;
  stage: Stage;
  status: EventStatus;
  amount?: MoneyJSON;
  fee?: MoneyJSON;
  /** For FX: the converted amount reported by the provider. */
  counterAmount?: MoneyJSON;
  fxRate?: string;
  occurredAt: string;
  ingestedAt: string;
  attempt?: number;
  errorCode?: string;
  errorMessage?: string;
  attributes: EventAttributes;
  /** Pseudonymous: hashed at ingest, never the raw identifier. */
  customerRef?: string;
  walletAddress?: string;
  /** Untrusted free text from the source. Never interpreted as instructions. */
  description?: string;
  integrity: { rawSha256: string; canonicalSha256: string };
  demo: boolean;
}

export interface LedgerEntry {
  id: string;
  workspaceId: WorkspaceId;
  /** Any reference resolvable to a payment (usually paymentId). */
  paymentRef: string;
  entryRef: string;
  account: string;
  direction: "debit" | "credit";
  amount: MoneyJSON;
  entryType: "reservation" | "settlement" | "fee" | "reversal" | "payout" | "release";
  postedAt: string;
  rawEventId: string;
  demo: boolean;
}

export interface EngineeringChange {
  id: string;
  workspaceId: WorkspaceId;
  kind: "deployment" | "pull_request" | "commit" | "build";
  service: string;
  version?: string;
  title: string;
  occurredAt: string;
  url?: string;
  jiraKey?: string;
  author?: string;
  /** Where this record came from. Synthetic records are demo data. */
  origin: "demo" | "import" | "teamwork_graph";
  demo: boolean;
}

/* ------------------------------------------------------------- derived -- */

export type PaymentState =
  | "completed"
  | "in_flight"
  | "stuck"
  | "failed"
  | "partially_completed"
  | "reversed"
  | "returned"
  | "unverified";

export const PAYMENT_STATES: PaymentState[] = [
  "completed",
  "in_flight",
  "stuck",
  "failed",
  "partially_completed",
  "reversed",
  "returned",
  "unverified",
];

export const PROBLEM_STATES: ReadonlySet<PaymentState> = new Set([
  "stuck",
  "failed",
  "partially_completed",
  "reversed",
  "returned",
  "unverified",
]);

export type LegState = "pending" | "succeeded" | "failed" | "reversed" | "returned";

export type SpineFlagCode =
  | "out_of_order_arrival"
  | "causal_violation"
  | "duplicate_delivery"
  | "multiple_attempts"
  | "missing_stage"
  | "success_without_downstream"
  | "reversal_after_settlement"
  | "conflicting_payment_ids"
  | "unexpected_transition"
  | "stale";

export interface SpineFlag {
  code: SpineFlagCode;
  message: string;
  eventIds: string[];
  stage?: Stage;
}

export interface SpineEvent {
  eventId: string;
  rawEventId: string;
  source: string;
  provider: string;
  sourceEventId: string;
  stage: Stage;
  status: EventStatus;
  occurredAt: string;
  ingestedAt: string;
  normalizationVersion: number;
  integrity: { rawSha256: string; canonicalSha256: string };
  refs: EventRefs;
  amount?: MoneyJSON;
  counterAmount?: MoneyJSON;
  fee?: MoneyJSON;
  fxRate?: string;
  attempt: number;
  errorCode?: string;
  duplicateOf?: string;
  /** Position in arrival order (by ingestion time) among this payment's events. */
  arrivalIndex: number;
}

export interface LegAttempt {
  attempt: number;
  state: LegState;
  providerRef?: string;
  eventIds: string[];
  startedAt: string;
  endedAt: string;
}

export interface PaymentLeg {
  stage: Stage;
  state: LegState | "missing";
  attempts: LegAttempt[];
  amount?: MoneyJSON;
  counterAmount?: MoneyJSON;
  fxRate?: string;
  fee?: MoneyJSON;
  providerRef?: string;
  startedAt?: string;
  completedAt?: string;
  expected: boolean;
}

export interface Payment {
  /** Deterministic payment key derived from its references. */
  id: string;
  workspaceId: WorkspaceId;
  refs: {
    paymentIds: string[];
    endToEndRefs: string[];
    providerRefs: string[];
    txHashes: string[];
    ledgerRefs: string[];
  };
  provider: string;
  providers: string[];
  route: string;
  corridor?: string;
  network?: string;
  direction: "outbound" | "inbound";
  sourceCurrency?: string;
  destinationCurrency?: string;
  originalAmount?: MoneyJSON;
  /** Amount at the furthest verified stage (destination currency when converted). */
  currentAmount?: MoneyJSON;
  creditedAmount?: MoneyJSON;
  state: PaymentState;
  stateReason: string;
  lastVerifiedEvent?: { eventId: string; stage: Stage; status: EventStatus; occurredAt: string };
  completeness: { present: number; expected: number; missingStages: Stage[] };
  legs: PaymentLeg[];
  events: SpineEvent[];
  flags: SpineFlag[];
  attributes: EventAttributes;
  customerRef?: string;
  walletAddress?: string;
  errorSignature?: string;
  firstEventAt: string;
  lastEventAt: string;
  asOf: string;
  demo: boolean;
}

/* --------------------------------------------------------- reconciliation -- */

export type Severity = "critical" | "high" | "medium" | "low" | "info";
export const SEVERITY_RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

export type RuleId =
  | "missing_leg"
  | "duplicate_event"
  | "duplicate_settlement"
  | "amount_mismatch"
  | "fx_discrepancy"
  | "fee_discrepancy"
  | "missing_confirmation"
  | "stale_state"
  | "inconsistent_provider_ref"
  | "partial_settlement"
  | "reversed_payment"
  | "ledger_inconsistency"
  | "unexpected_transition"
  | "broken_relationship";

export const RULE_IDS: readonly RuleId[] = [
  "missing_leg",
  "duplicate_event",
  "duplicate_settlement",
  "amount_mismatch",
  "fx_discrepancy",
  "fee_discrepancy",
  "missing_confirmation",
  "stale_state",
  "inconsistent_provider_ref",
  "partial_settlement",
  "reversed_payment",
  "ledger_inconsistency",
  "unexpected_transition",
  "broken_relationship",
];

export interface ReconciliationConfig {
  fxToleranceBps: number;
  feeToleranceMinor: number;
  staleAfterMinutes: number;
  confirmationWindowMinutes: number;
  duplicateWindowMinutes: number;
  /** Fee schedule per provider: fixed minor units of the fee currency + bps of the amount. */
  feeSchedules: Record<string, { bps: number; fixedMinor: number; currency?: string }>;
  disabledRules: RuleId[];
}

export const DEFAULT_RECON_CONFIG: ReconciliationConfig = {
  fxToleranceBps: 50,
  feeToleranceMinor: 0,
  staleAfterMinutes: 60,
  confirmationWindowMinutes: 30,
  duplicateWindowMinutes: 15,
  feeSchedules: {},
  disabledRules: [],
};

export interface ReconciliationFinding {
  id: string;
  workspaceId: WorkspaceId;
  runId: string;
  paymentId: string;
  ruleId: RuleId;
  title: string;
  severity: Severity;
  expected: string;
  observed: string;
  difference?: string;
  differenceAmount?: MoneyJSON;
  sourceRecordIds: string[];
  detectedAt: string;
  determinism: "deterministic" | "threshold";
  explanation: string;
  procedure: string[];
  status: "open" | "acknowledged" | "resolved";
  demo: boolean;
}

export interface ReconciliationRun {
  id: string;
  workspaceId: WorkspaceId;
  startedAt: string;
  completedAt: string;
  asOf: string;
  config: ReconciliationConfig;
  scope: { paymentIds?: string[]; all: boolean };
  paymentsEvaluated: number;
  findingsCount: number;
  bySeverity: Record<Severity, number>;
  byRule: Partial<Record<RuleId, number>>;
  triggeredBy: string;
  inputDigest: string;
}

/* ------------------------------------------------------------- incidents -- */

export type CohortAttribute =
  | "provider"
  | "corridor"
  | "endpoint"
  | "webhookProcessor"
  | "route"
  | "errorSignature"
  | "integrationVersion"
  | "network"
  | "timeWindow";

export interface AttributeStat {
  attribute: CohortAttribute;
  value: string;
  /** Problem payments with this value. */
  support: number;
  problemTotal: number;
  /** All payments in the baseline window with this value. */
  baselineWithValue: number;
  baselineTotal: number;
  /** Failure rate among payments with the value vs without it. */
  rateWith: string;
  rateWithout: string;
  /** Lift = rateWith / overall problem rate, as a decimal string. */
  lift: string;
  /** Two-proportion z statistic as a decimal string. */
  zScore: string;
}

export interface Observation {
  text: string;
  /** "fact" = read directly from records; "interpretation" = derived judgement. */
  kind: "fact" | "interpretation";
  recordIds: string[];
  at?: string;
}

export type HypothesisStatus = "hypothesis" | "confirmed" | "rejected";

export interface RootCauseHypothesis {
  id: string;
  incidentId: string;
  title: string;
  category: "deployment" | "provider" | "endpoint" | "webhook_processor" | "integration" | "corridor" | "network" | "route" | "data_quality";
  status: HypothesisStatus;
  score: number;
  scoreBreakdown: Array<{ factor: string; points: number; reason: string }>;
  strength: "strong" | "moderate" | "weak";
  supporting: Observation[];
  contradicting: Observation[];
  missingEvidence: string[];
  relatedPaymentIds: string[];
  relatedChangeIds: string[];
  relatedJiraKeys: string[];
  decidedBy?: string;
  decidedAt?: string;
}

export interface ExposureLine {
  category: ExposureCategory;
  currency: string;
  amount: string;
  count: number;
  paymentIds: string[];
}

export type ExposureCategory =
  | "confirmed_failed"
  | "unresolved"
  | "potential_duplicate"
  | "pending_payout"
  | "returned"
  | "reversed"
  | "unverified_settlement";

export interface Exposure {
  lines: ExposureLine[];
  trace: string[];
  /** Exposure of each payment in exactly one principal category. */
  assignment: Record<string, ExposureCategory>;
}

export type IncidentStatus = "open" | "investigating" | "mitigated" | "resolved";

export interface Incident {
  id: string;
  workspaceId: WorkspaceId;
  title: string;
  description: string;
  severity: Severity;
  status: IncidentStatus;
  detectedAt: string;
  updatedAt: string;
  onsetAt: string;
  suspected: { attribute: CohortAttribute; value: string }[];
  paymentIds: string[];
  sharedAttributes: AttributeStat[];
  differingAttributes: { attribute: CohortAttribute; values: Record<string, number> }[];
  failureSignature: string;
  exposure: Exposure;
  hypotheses: RootCauseHypothesis[];
  relatedChangeIds: string[];
  engineeringOwner?: string;
  jiraKeys: string[];
  nextSteps: string[];
  method: string;
  demo: boolean;
}

/* ---------------------------------------------------------------- graph -- */

export type NodeType =
  | "payment"
  | "leg"
  | "event"
  | "ledger"
  | "provider"
  | "route"
  | "service"
  | "blockchain_tx"
  | "customer"
  | "deployment"
  | "pull_request"
  | "commit"
  | "jira"
  | "confluence"
  | "incident"
  | "finding"
  | "team";

export type EdgeStatus = "verified" | "inferred" | "suggested" | "unresolved";

export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  meta: Record<string, string | number | boolean | undefined>;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  relation: string;
  status: EdgeStatus;
  reason: string;
  evidence: string[];
}

export interface EvidenceGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/* ------------------------------------------------------------- platform -- */

export interface AtlassianLink {
  id: string;
  workspaceId: WorkspaceId;
  targetType: "payment" | "incident" | "finding";
  targetId: string;
  jiraKey: string;
  jiraUrl?: string;
  createdBy: string;
  createdAt: string;
  relation: "investigates" | "relates_to";
}

export interface AuditEvent {
  id: string;
  workspaceId: WorkspaceId;
  actor: string;
  action: string;
  targetType: string;
  targetId: string;
  at: string;
  detail: Record<string, unknown>;
}

export type Role = "viewer" | "analyst" | "admin";

export interface WorkspaceSettings {
  recon: ReconciliationConfig;
  roles: Record<string, Role>;
  defaultRole: Role;
  retentionDays: number;
  maskCustomerData: boolean;
}

export interface InvestigationReport {
  id: string;
  workspaceId: WorkspaceId;
  type: ReportType;
  title: string;
  scope: string;
  generatedAt: string;
  generatedBy: string;
  sections: ReportSection[];
  demo: boolean;
}

export type ReportType = "payment" | "incident" | "reconciliation" | "provider" | "exposure" | "operations";

export interface ReportStatement {
  text: string;
  kind: "fact" | "interpretation" | "calculation";
  sources: string[];
}

export interface ReportSection {
  heading: string;
  statements: ReportStatement[];
  table?: { columns: string[]; rows: string[][] };
}
