import type {
  AtlassianLink,
  AuditEvent,
  CanonicalEvent,
  DataSource,
  EngineeringChange,
  ImportJob,
  Incident,
  InvestigationReport,
  LedgerEntry,
  Payment,
  PaymentState,
  RawEvent,
  ReconciliationFinding,
  ReconciliationRun,
  RuleId,
  Severity,
  WorkspaceSettings,
} from "../domain/types";

export interface PaymentQuery {
  /** Matches payment id, any reference, tx hash, customer ref, wallet address. */
  text?: string;
  provider?: string;
  currency?: string;
  network?: string;
  corridor?: string;
  states?: PaymentState[];
  incidentId?: string;
  jiraKey?: string;
  from?: string;
  to?: string;
  sort?: "lastEventAt" | "firstEventAt" | "amount" | "state" | "provider" | "id";
  dir?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

/** Payment without the heavy event/leg arrays, for lists. */
export type PaymentSummary = Omit<Payment, "events" | "legs" | "flags"> & { flagCodes: string[]; findingCount: number; incidentIds: string[] };

export interface FindingQuery {
  paymentId?: string;
  ruleId?: RuleId;
  severity?: Severity;
  status?: ReconciliationFinding["status"];
  limit?: number;
  offset?: number;
}

/** A human decision on derived data. Kept apart from derived records so recomputation never loses it. */
export interface Decision {
  workspaceId: string;
  targetType: "incident" | "hypothesis";
  targetId: string;
  value: string;
  note?: string;
  decidedBy: string;
  decidedAt: string;
}

export interface Page<T> {
  items: T[];
  total: number;
}

/**
 * The one storage contract. Every method is scoped by workspace; nothing in
 * the engine or services touches a storage backend directly.
 */
export interface Repository {
  readonly kind: "memory" | "sql";

  upsertSource(s: DataSource): Promise<void>;
  listSources(ws: string): Promise<DataSource[]>;

  saveImportJob(job: ImportJob): Promise<void>;
  listImportJobs(ws: string, limit?: number): Promise<ImportJob[]>;

  /** Inserts raw events whose id is new; returns the ids that were inserted. */
  insertRawEvents(ws: string, raws: RawEvent[]): Promise<Set<string>>;
  getRawEvents(ws: string, ids: string[]): Promise<RawEvent[]>;
  listRawEventsByJob(ws: string, jobId: string): Promise<RawEvent[]>;

  /** Ids among `ids` that already exist as canonical events. */
  existingEventIds(ws: string, ids: string[]): Promise<Set<string>>;
  /** Inserts new canonical events, or replaces an existing one only when its normalization version is higher. */
  putCanonicalEvents(ws: string, events: CanonicalEvent[]): Promise<void>;
  listCanonicalEvents(ws: string): Promise<CanonicalEvent[]>;
  getCanonicalEvents(ws: string, ids: string[]): Promise<CanonicalEvent[]>;

  putLedgerEntries(ws: string, entries: LedgerEntry[]): Promise<void>;
  listLedgerEntries(ws: string): Promise<LedgerEntry[]>;

  putChanges(ws: string, changes: EngineeringChange[]): Promise<void>;
  listChanges(ws: string): Promise<EngineeringChange[]>;

  /** Replaces the derived payment set (reconstruction output). */
  replacePayments(ws: string, payments: Payment[]): Promise<void>;
  getPayment(ws: string, id: string): Promise<Payment | undefined>;
  getPayments(ws: string, ids: string[]): Promise<Payment[]>;
  listAllPayments(ws: string): Promise<Payment[]>;
  queryPayments(ws: string, q: PaymentQuery): Promise<Page<PaymentSummary>>;

  saveReconciliation(ws: string, run: ReconciliationRun, findings: ReconciliationFinding[]): Promise<void>;
  latestRun(ws: string): Promise<ReconciliationRun | undefined>;
  listRuns(ws: string, limit?: number): Promise<ReconciliationRun[]>;
  queryFindings(ws: string, q: FindingQuery): Promise<Page<ReconciliationFinding>>;
  updateFindingStatus(ws: string, id: string, status: ReconciliationFinding["status"]): Promise<boolean>;

  /** Replaces engine-derived incidents; human-owned fields (status, hypothesis decisions) are carried over by the service. */
  replaceIncidents(ws: string, incidents: Incident[]): Promise<void>;
  listIncidents(ws: string): Promise<Incident[]>;
  getIncident(ws: string, id: string): Promise<Incident | undefined>;
  saveIncident(ws: string, incident: Incident): Promise<void>;

  saveDecision(d: Decision): Promise<void>;
  listDecisions(ws: string): Promise<Decision[]>;

  saveLink(link: AtlassianLink): Promise<void>;
  listLinks(ws: string, filter?: { targetId?: string; jiraKey?: string }): Promise<AtlassianLink[]>;

  appendAudit(e: AuditEvent): Promise<void>;
  listAudit(ws: string, limit?: number): Promise<AuditEvent[]>;

  getSettings(ws: string): Promise<WorkspaceSettings | undefined>;
  saveSettings(ws: string, s: WorkspaceSettings): Promise<void>;

  saveReport(r: InvestigationReport): Promise<void>;
  getReport(ws: string, id: string): Promise<InvestigationReport | undefined>;
  listReports(ws: string, limit?: number): Promise<InvestigationReport[]>;

  /** Records a webhook delivery id; false if it was seen before (replay). */
  recordDelivery(ws: string, deliveryId: string, at: string): Promise<boolean>;
  /** Releases a delivery whose processing failed, so the sender's retry is processed. */
  forgetDelivery(ws: string, deliveryId: string): Promise<void>;

  getMeta(ws: string, key: string): Promise<string | undefined>;
  setMeta(ws: string, key: string, value: string): Promise<void>;

  /** Removes every record flagged demo in the workspace. */
  deleteDemoData(ws: string): Promise<number>;
}

/* ---------------------------------------------------- shared semantics -- */

export function toSummary(p: Payment, findingCount: number, incidentIds: string[]): PaymentSummary {
  const { events: _e, legs: _l, flags, ...rest } = p;
  return { ...rest, flagCodes: [...new Set(flags.map((f) => f.code))].sort(), findingCount, incidentIds };
}

/** Text that a payment search matches against; identical for both backends. */
export function searchText(p: Payment): string {
  return [p.id, ...p.refs.paymentIds, ...p.refs.endToEndRefs, ...p.refs.providerRefs, ...p.refs.txHashes, ...p.refs.ledgerRefs, p.customerRef, p.walletAddress].filter(Boolean).join(" ").toLowerCase();
}

export function clampPage(q: { limit?: number; offset?: number }): { limit: number; offset: number } {
  const limit = Math.max(1, Math.min(500, Math.floor(q.limit ?? 50)));
  const offset = Math.max(0, Math.floor(q.offset ?? 0));
  return { limit, offset };
}
