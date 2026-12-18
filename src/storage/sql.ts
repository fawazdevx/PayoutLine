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
  RawEvent,
  ReconciliationFinding,
  ReconciliationRun,
  WorkspaceSettings,
} from "../domain/types";
import { SEVERITY_RANK } from "../domain/types";
import { clampPage, type Decision, type FindingQuery, type Page, type PaymentQuery, type PaymentSummary, type Repository, searchText, toSummary } from "./repository";
import { type Dialect, table } from "./schema";

export type SqlParam = string | number | null;

/** The minimal executor both Forge SQL and SQLite satisfy. */
export interface SqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  execute(sql: string, params?: SqlParam[]): Promise<{ affectedRows: number }>;
}

/** Rows per multi-row INSERT and per IN (...) list; keeps each request well under Forge SQL's 1 MiB limit. */
const BATCH = 50;
/** Page size when reading whole tables; keeps each response under Forge SQL's 4 MiB limit. */
const READ_PAGE = 200;

function chunks<T>(xs: T[], n = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

const parse = <T>(s: unknown): T => JSON.parse(String(s)) as T;
const b = (v: boolean) => (v ? 1 : 0);

/**
 * Relational implementation of the repository contract. Every statement is
 * parameterized and carries workspace_id in its WHERE clause or key.
 */
export class SqlRepository implements Repository {
  readonly kind = "sql" as const;
  constructor(
    private readonly db: SqlExecutor,
    private readonly dialect: Dialect,
  ) {}

  /* ------------------------------------------------------------ helpers -- */

  private async insertRows(tableName: string, rows: Record<string, SqlParam>[], mode: "ignore" | "upsert"): Promise<number> {
    if (rows.length === 0) return 0;
    const t = table(tableName);
    const cols = t.columns.map((c) => c.name);
    let affected = 0;
    for (const chunk of chunks(rows)) {
      const placeholders = chunk.map(() => `(${cols.map(() => "?").join(", ")})`).join(", ");
      const params = chunk.flatMap((r) => cols.map((c) => r[c] ?? null));
      const nonKey = cols.filter((c) => !t.primaryKey.includes(c));
      let sql: string;
      if (mode === "ignore") {
        sql = `${this.dialect === "mysql" ? "INSERT IGNORE" : "INSERT OR IGNORE"} INTO ${tableName} (${cols.join(", ")}) VALUES ${placeholders}`;
      } else if (this.dialect === "mysql") {
        sql = `INSERT INTO ${tableName} (${cols.join(", ")}) VALUES ${placeholders} ON DUPLICATE KEY UPDATE ${nonKey.map((c) => `${c} = VALUES(${c})`).join(", ")}`;
      } else {
        sql = `INSERT INTO ${tableName} (${cols.join(", ")}) VALUES ${placeholders} ON CONFLICT (${t.primaryKey.join(", ")}) DO UPDATE SET ${nonKey.map((c) => `${c} = excluded.${c}`).join(", ")}`;
      }
      if (mode === "upsert" && nonKey.length === 0) {
        sql = `${this.dialect === "mysql" ? "INSERT IGNORE" : "INSERT OR IGNORE"} INTO ${tableName} (${cols.join(", ")}) VALUES ${placeholders}`;
      }
      affected += (await this.db.execute(sql, params)).affectedRows;
    }
    return affected;
  }

  private async docs<T>(sql: string, params: SqlParam[], column = "doc"): Promise<T[]> {
    const rows = await this.db.query<Record<string, unknown>>(sql, params);
    return rows.map((r) => parse<T>(r[column]));
  }

  /** Reads a whole workspace table page by page. */
  private async allDocs<T>(tableName: string, ws: string, orderBy = "id", column = "doc"): Promise<T[]> {
    const out: T[] = [];
    for (let offset = 0; ; offset += READ_PAGE) {
      const page = await this.docs<T>(`SELECT ${column} FROM ${tableName} WHERE workspace_id = ? ORDER BY ${orderBy} LIMIT ${READ_PAGE} OFFSET ${offset}`, [ws], column);
      out.push(...page);
      if (page.length < READ_PAGE) return out;
    }
  }

  private async byIds<T>(tableName: string, ws: string, ids: string[], column = "doc"): Promise<T[]> {
    const out: T[] = [];
    for (const chunk of chunks([...new Set(ids)])) {
      out.push(...(await this.docs<T>(`SELECT ${column} FROM ${tableName} WHERE workspace_id = ? AND id IN (${chunk.map(() => "?").join(", ")})`, [ws, ...chunk], column)));
    }
    return out;
  }

  /* ------------------------------------------------------------ sources -- */

  async upsertSource(s: DataSource) {
    await this.insertRows("data_sources", [{ workspace_id: s.workspaceId, id: s.id, kind: s.kind, created_at: s.createdAt, demo: b(s.demo), doc: JSON.stringify(s) }], "upsert");
  }
  async listSources(ws: string) {
    return this.allDocs<DataSource>("data_sources", ws, "created_at, id");
  }

  async saveImportJob(job: ImportJob) {
    await this.insertRows("import_jobs", [{ workspace_id: job.workspaceId, id: job.id, source_id: job.sourceId, created_at: job.createdAt, demo: b(job.demo), doc: JSON.stringify(job) }], "upsert");
  }
  async listImportJobs(ws: string, limit = 50) {
    return this.docs<ImportJob>(`SELECT doc FROM import_jobs WHERE workspace_id = ? ORDER BY created_at DESC, id LIMIT ${Math.floor(limit)}`, [ws]);
  }

  /* -------------------------------------------------------------- events -- */

  async insertRawEvents(ws: string, raws: RawEvent[]) {
    for (const r of raws) if (r.workspaceId !== ws) throw new Error("Workspace mismatch on raw event");
    const existing = new Set<string>();
    for (const chunk of chunks(raws.map((r) => r.id))) {
      const rows = await this.db.query<{ id: string }>(`SELECT id FROM raw_events WHERE workspace_id = ? AND id IN (${chunk.map(() => "?").join(", ")})`, [ws, ...chunk]);
      for (const r of rows) existing.add(r.id);
    }
    const fresh = raws.filter((r, i) => !existing.has(r.id) && raws.findIndex((x) => x.id === r.id) === i);
    await this.insertRows(
      "raw_events",
      fresh.map((r) => ({
        workspace_id: ws,
        id: r.id,
        source_id: r.sourceId,
        import_job_id: r.importJobId ?? null,
        format: r.format,
        sha256: r.sha256,
        received_at: r.receivedAt,
        demo: b(r.demo),
        payload: JSON.stringify(r),
      })),
      "ignore",
    );
    return new Set(fresh.map((r) => r.id));
  }
  async getRawEvents(ws: string, ids: string[]) {
    return this.byIds<RawEvent>("raw_events", ws, ids, "payload");
  }

  async listRawEventsByJob(ws: string, jobId: string) {
    return this.docs<RawEvent>("SELECT payload FROM raw_events WHERE workspace_id = ? AND import_job_id = ? ORDER BY id", [ws, jobId], "payload");
  }

  async existingEventIds(ws: string, ids: string[]) {
    const out = new Set<string>();
    for (const chunk of chunks([...new Set(ids)])) {
      const rows = await this.db.query<{ id: string }>(`SELECT id FROM canonical_events WHERE workspace_id = ? AND id IN (${chunk.map(() => "?").join(", ")})`, [ws, ...chunk]);
      for (const r of rows) out.add(r.id);
    }
    return out;
  }
  async putCanonicalEvents(ws: string, events: CanonicalEvent[]) {
    for (const e of events) if (e.workspaceId !== ws) throw new Error("Workspace mismatch on canonical event");
    const versions = new Map<string, number>();
    for (const chunk of chunks(events.map((e) => e.id))) {
      const rows = await this.db.query<{ id: string; normalization_version: number }>(
        `SELECT id, normalization_version FROM canonical_events WHERE workspace_id = ? AND id IN (${chunk.map(() => "?").join(", ")})`,
        [ws, ...chunk],
      );
      for (const r of rows) versions.set(r.id, Number(r.normalization_version));
    }
    const rows = events
      .filter((e) => !versions.has(e.id) || e.normalizationVersion > (versions.get(e.id) ?? 0))
      .map((e) => ({
        workspace_id: ws,
        id: e.id,
        raw_event_id: e.rawEventId,
        normalization_version: e.normalizationVersion,
        provider: e.provider,
        stage: e.stage,
        status: e.status,
        occurred_at: e.occurredAt,
        ingested_at: e.ingestedAt,
        demo: b(e.demo),
        doc: JSON.stringify(e),
      }));
    await this.insertRows("canonical_events", rows, "upsert");
  }
  async listCanonicalEvents(ws: string) {
    return this.allDocs<CanonicalEvent>("canonical_events", ws);
  }
  async getCanonicalEvents(ws: string, ids: string[]) {
    return this.byIds<CanonicalEvent>("canonical_events", ws, ids);
  }

  async putLedgerEntries(ws: string, entries: LedgerEntry[]) {
    await this.insertRows(
      "ledger_entries",
      entries.map((l) => ({ workspace_id: ws, id: l.id, payment_ref: l.paymentRef, posted_at: l.postedAt, demo: b(l.demo), doc: JSON.stringify(l) })),
      "ignore",
    );
  }
  async listLedgerEntries(ws: string) {
    return this.allDocs<LedgerEntry>("ledger_entries", ws);
  }

  async putChanges(ws: string, changes: EngineeringChange[]) {
    await this.insertRows(
      "engineering_changes",
      changes.map((c) => ({ workspace_id: ws, id: c.id, kind: c.kind, service: c.service, occurred_at: c.occurredAt, demo: b(c.demo), doc: JSON.stringify(c) })),
      "upsert",
    );
  }
  async listChanges(ws: string) {
    return this.allDocs<EngineeringChange>("engineering_changes", ws, "occurred_at, id");
  }

  /* ------------------------------------------------------------ payments -- */

  async replacePayments(ws: string, payments: Payment[]) {
    await this.db.execute("DELETE FROM payments WHERE workspace_id = ?", [ws]);
    await this.insertRows(
      "payments",
      payments.map((p) => ({
        workspace_id: ws,
        id: p.id,
        state: p.state,
        provider: p.provider,
        source_currency: p.sourceCurrency ?? null,
        destination_currency: p.destinationCurrency ?? null,
        network: p.network ?? null,
        corridor: p.corridor ?? null,
        first_event_at: p.firstEventAt,
        last_event_at: p.lastEventAt,
        amount_currency: p.currentAmount?.currency ?? null,
        amount_minor: p.currentAmount?.amount ?? null,
        search_text: searchText(p),
        demo: b(p.demo),
        summary: JSON.stringify(toSummary(p, 0, [])),
        doc: JSON.stringify(p),
      })),
      "upsert",
    );
  }
  async getPayment(ws: string, id: string) {
    return (await this.docs<Payment>("SELECT doc FROM payments WHERE workspace_id = ? AND id = ?", [ws, id]))[0];
  }
  async getPayments(ws: string, ids: string[]) {
    return this.byIds<Payment>("payments", ws, ids);
  }
  async listAllPayments(ws: string) {
    return this.allDocs<Payment>("payments", ws);
  }

  async queryPayments(ws: string, q: PaymentQuery): Promise<Page<PaymentSummary>> {
    const where: string[] = ["p.workspace_id = ?"];
    const params: SqlParam[] = [ws];
    if (q.provider) {
      where.push("p.provider = ?");
      params.push(q.provider);
    }
    if (q.currency) {
      where.push("(p.source_currency = ? OR p.destination_currency = ?)");
      params.push(q.currency, q.currency);
    }
    if (q.network) {
      where.push("p.network = ?");
      params.push(q.network);
    }
    if (q.corridor) {
      where.push("p.corridor = ?");
      params.push(q.corridor);
    }
    if (q.states && q.states.length > 0) {
      where.push(`p.state IN (${q.states.map(() => "?").join(", ")})`);
      params.push(...q.states);
    }
    if (q.from) {
      where.push("p.last_event_at >= ?");
      params.push(q.from);
    }
    if (q.to) {
      where.push("p.first_event_at <= ?");
      params.push(q.to);
    }
    if (q.text?.trim()) {
      where.push("p.search_text LIKE ?");
      params.push(
        `%${q.text
          .trim()
          .toLowerCase()
          .replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
      );
    }
    if (q.incidentId) {
      where.push("p.id IN (SELECT payment_id FROM incident_payments WHERE workspace_id = ? AND incident_id = ?)");
      params.push(ws, q.incidentId);
    }
    if (q.jiraKey) {
      where.push(
        "(p.id IN (SELECT target_id FROM atlassian_links WHERE workspace_id = ? AND jira_key = ? AND target_type = 'payment') OR p.id IN (SELECT ip.payment_id FROM incident_payments ip JOIN atlassian_links l ON l.workspace_id = ip.workspace_id AND l.target_id = ip.incident_id WHERE ip.workspace_id = ? AND l.jira_key = ? AND l.target_type = 'incident'))",
      );
      params.push(ws, q.jiraKey.toUpperCase(), ws, q.jiraKey.toUpperCase());
    }
    const dir = q.dir === "asc" ? "ASC" : "DESC";
    const order: Record<NonNullable<PaymentQuery["sort"]>, string> = {
      lastEventAt: `p.last_event_at ${dir}`,
      firstEventAt: `p.first_event_at ${dir}`,
      amount: `p.amount_currency ${dir}, p.amount_minor ${dir}`,
      state: `p.state ${dir}`,
      provider: `p.provider ${dir}`,
      id: `p.id ${dir}`,
    };
    const { limit, offset } = clampPage(q);
    const whereSql = where.join(" AND ");
    const likeEscape = this.dialect === "sqlite" ? " ESCAPE '\\'" : "";
    const finalWhere = q.text?.trim() ? whereSql.replace("p.search_text LIKE ?", `p.search_text LIKE ?${likeEscape}`) : whereSql;
    const totalRow = await this.db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM payments p WHERE ${finalWhere}`, params);
    const rows = await this.db.query<{ id: string; summary: string }>(
      `SELECT p.id, p.summary FROM payments p WHERE ${finalWhere} ORDER BY ${order[q.sort ?? "lastEventAt"]}, p.id ASC LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    const ids = rows.map((r) => r.id);
    const counts = new Map<string, number>();
    const incs = new Map<string, string[]>();
    for (const chunk of chunks(ids)) {
      if (chunk.length === 0) continue;
      const ph = chunk.map(() => "?").join(", ");
      for (const r of await this.db.query<{ payment_id: string; n: number }>(
        `SELECT payment_id, COUNT(*) AS n FROM reconciliation_findings WHERE workspace_id = ? AND payment_id IN (${ph}) GROUP BY payment_id`,
        [ws, ...chunk],
      )) {
        counts.set(r.payment_id, Number(r.n));
      }
      for (const r of await this.db.query<{ payment_id: string; incident_id: string }>(
        `SELECT payment_id, incident_id FROM incident_payments WHERE workspace_id = ? AND payment_id IN (${ph}) ORDER BY incident_id`,
        [ws, ...chunk],
      )) {
        incs.set(r.payment_id, [...(incs.get(r.payment_id) ?? []), r.incident_id]);
      }
    }
    return {
      total: Number(totalRow[0]?.n ?? 0),
      items: rows.map((r) => ({ ...parse<PaymentSummary>(r.summary), findingCount: counts.get(r.id) ?? 0, incidentIds: incs.get(r.id) ?? [] })),
    };
  }

  /* ------------------------------------------------------ reconciliation -- */

  async saveReconciliation(ws: string, run: ReconciliationRun, findings: ReconciliationFinding[]) {
    const prior = new Map<string, string>();
    for (const r of await this.db.query<{ id: string; status: string }>("SELECT id, status FROM reconciliation_findings WHERE workspace_id = ? AND status <> 'open'", [ws])) {
      prior.set(r.id, r.status);
    }
    await this.insertRows("reconciliation_runs", [{ workspace_id: ws, id: run.id, completed_at: run.completedAt, doc: JSON.stringify(run) }], "upsert");
    await this.db.execute("DELETE FROM reconciliation_findings WHERE workspace_id = ?", [ws]);
    await this.insertRows(
      "reconciliation_findings",
      findings.map((f0) => {
        const status = (prior.get(f0.id) as ReconciliationFinding["status"] | undefined) ?? f0.status;
        const f = { ...f0, status };
        return {
          workspace_id: ws,
          id: f.id,
          run_id: f.runId,
          payment_id: f.paymentId,
          rule_id: f.ruleId,
          severity: f.severity,
          severity_rank: SEVERITY_RANK[f.severity],
          status: f.status,
          demo: b(f.demo),
          doc: JSON.stringify(f),
        };
      }),
      "upsert",
    );
  }
  async latestRun(ws: string) {
    return (await this.docs<ReconciliationRun>("SELECT doc FROM reconciliation_runs WHERE workspace_id = ? ORDER BY completed_at DESC, id LIMIT 1", [ws]))[0];
  }
  async listRuns(ws: string, limit = 20) {
    return this.docs<ReconciliationRun>(`SELECT doc FROM reconciliation_runs WHERE workspace_id = ? ORDER BY completed_at DESC, id LIMIT ${Math.floor(limit)}`, [ws]);
  }
  async queryFindings(ws: string, q: FindingQuery) {
    const where = ["workspace_id = ?"];
    const params: SqlParam[] = [ws];
    if (q.paymentId) {
      where.push("payment_id = ?");
      params.push(q.paymentId);
    }
    if (q.ruleId) {
      where.push("rule_id = ?");
      params.push(q.ruleId);
    }
    if (q.severity) {
      where.push("severity = ?");
      params.push(q.severity);
    }
    if (q.status) {
      where.push("status = ?");
      params.push(q.status);
    }
    const { limit, offset } = clampPage(q);
    const w = where.join(" AND ");
    const total = await this.db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM reconciliation_findings WHERE ${w}`, params);
    const items = await this.docs<ReconciliationFinding>(`SELECT doc FROM reconciliation_findings WHERE ${w} ORDER BY severity_rank DESC, payment_id, id LIMIT ${limit} OFFSET ${offset}`, params);
    return { total: Number(total[0]?.n ?? 0), items };
  }
  async updateFindingStatus(ws: string, id: string, status: ReconciliationFinding["status"]) {
    const f = (await this.docs<ReconciliationFinding>("SELECT doc FROM reconciliation_findings WHERE workspace_id = ? AND id = ?", [ws, id]))[0];
    if (!f) return false;
    f.status = status;
    await this.db.execute("UPDATE reconciliation_findings SET status = ?, doc = ? WHERE workspace_id = ? AND id = ?", [status, JSON.stringify(f), ws, id]);
    return true;
  }

  /* ----------------------------------------------------------- incidents -- */

  async replaceIncidents(ws: string, incidents: Incident[]) {
    await this.db.execute("DELETE FROM incident_payments WHERE workspace_id = ?", [ws]);
    await this.db.execute("DELETE FROM incidents WHERE workspace_id = ?", [ws]);
    for (const i of incidents) await this.saveIncident(ws, i);
  }
  async listIncidents(ws: string) {
    return this.allDocs<Incident>("incidents", ws, "onset_at DESC, id");
  }
  async getIncident(ws: string, id: string) {
    return (await this.docs<Incident>("SELECT doc FROM incidents WHERE workspace_id = ? AND id = ?", [ws, id]))[0];
  }
  async saveIncident(ws: string, i: Incident) {
    await this.insertRows("incidents", [{ workspace_id: ws, id: i.id, onset_at: i.onsetAt, severity: i.severity, demo: b(i.demo), doc: JSON.stringify(i) }], "upsert");
    await this.db.execute("DELETE FROM incident_payments WHERE workspace_id = ? AND incident_id = ?", [ws, i.id]);
    await this.insertRows(
      "incident_payments",
      i.paymentIds.map((pid) => ({ workspace_id: ws, incident_id: i.id, payment_id: pid })),
      "ignore",
    );
  }

  async saveDecision(d: Decision) {
    await this.insertRows("decisions", [{ workspace_id: d.workspaceId, target_id: d.targetId, target_type: d.targetType, decided_at: d.decidedAt, doc: JSON.stringify(d) }], "upsert");
  }
  async listDecisions(ws: string) {
    return this.docs<Decision>("SELECT doc FROM decisions WHERE workspace_id = ? ORDER BY decided_at", [ws]);
  }

  /* -------------------------------------------------------------- links -- */

  async saveLink(l: AtlassianLink) {
    const exists = await this.db.query("SELECT id FROM atlassian_links WHERE workspace_id = ? AND target_id = ? AND jira_key = ?", [l.workspaceId, l.targetId, l.jiraKey]);
    if (exists.length > 0) return;
    await this.insertRows(
      "atlassian_links",
      [{ workspace_id: l.workspaceId, id: l.id, target_type: l.targetType, target_id: l.targetId, jira_key: l.jiraKey, created_at: l.createdAt, doc: JSON.stringify(l) }],
      "ignore",
    );
  }
  async listLinks(ws: string, filter?: { targetId?: string; jiraKey?: string }) {
    const where = ["workspace_id = ?"];
    const params: SqlParam[] = [ws];
    if (filter?.targetId) {
      where.push("target_id = ?");
      params.push(filter.targetId);
    }
    if (filter?.jiraKey) {
      where.push("jira_key = ?");
      params.push(filter.jiraKey.toUpperCase());
    }
    return this.docs<AtlassianLink>(`SELECT doc FROM atlassian_links WHERE ${where.join(" AND ")} ORDER BY created_at, id`, params);
  }

  /* -------------------------------------------------------------- audit -- */

  async appendAudit(e: AuditEvent) {
    await this.insertRows("audit_events", [{ workspace_id: e.workspaceId, id: e.id, at: e.at, action: e.action, actor: e.actor, doc: JSON.stringify(e) }], "ignore");
  }
  async listAudit(ws: string, limit = 100) {
    return this.docs<AuditEvent>(`SELECT doc FROM audit_events WHERE workspace_id = ? ORDER BY at DESC, id DESC LIMIT ${Math.floor(limit)}`, [ws]);
  }

  async getSettings(ws: string) {
    return (await this.docs<WorkspaceSettings>("SELECT doc FROM workspace_settings WHERE workspace_id = ?", [ws]))[0];
  }
  async saveSettings(ws: string, s: WorkspaceSettings) {
    await this.insertRows("workspace_settings", [{ workspace_id: ws, doc: JSON.stringify(s) }], "upsert");
  }

  async saveReport(r: InvestigationReport) {
    await this.insertRows("investigation_reports", [{ workspace_id: r.workspaceId, id: r.id, generated_at: r.generatedAt, demo: b(r.demo), doc: JSON.stringify(r) }], "upsert");
  }
  async getReport(ws: string, id: string) {
    return (await this.docs<InvestigationReport>("SELECT doc FROM investigation_reports WHERE workspace_id = ? AND id = ?", [ws, id]))[0];
  }
  async listReports(ws: string, limit = 50) {
    return this.docs<InvestigationReport>(`SELECT doc FROM investigation_reports WHERE workspace_id = ? ORDER BY generated_at DESC, id LIMIT ${Math.floor(limit)}`, [ws]);
  }

  async recordDelivery(ws: string, deliveryId: string, at: string) {
    const n = await this.insertRows("webhook_deliveries", [{ workspace_id: ws, delivery_id: deliveryId, received_at: at }], "ignore");
    return n > 0;
  }

  async forgetDelivery(ws: string, deliveryId: string) {
    await this.db.execute("DELETE FROM webhook_deliveries WHERE workspace_id = ? AND delivery_id = ?", [ws, deliveryId]);
  }

  async getMeta(ws: string, key: string) {
    const r = await this.db.query<{ meta_value: string }>("SELECT meta_value FROM workspace_meta WHERE workspace_id = ? AND meta_key = ?", [ws, key]);
    return r[0]?.meta_value;
  }
  async setMeta(ws: string, key: string, value: string) {
    await this.insertRows("workspace_meta", [{ workspace_id: ws, meta_key: key, meta_value: value }], "upsert");
  }

  async deleteDemoData(ws: string) {
    let n = 0;
    for (const t of ["data_sources", "import_jobs", "raw_events", "canonical_events", "ledger_entries", "engineering_changes", "payments", "reconciliation_findings", "investigation_reports"]) {
      n += (await this.db.execute(`DELETE FROM ${t} WHERE workspace_id = ? AND demo = 1`, [ws])).affectedRows;
    }
    n += (await this.db.execute("DELETE FROM incident_payments WHERE workspace_id = ? AND incident_id IN (SELECT id FROM incidents WHERE workspace_id = ? AND demo = 1)", [ws, ws])).affectedRows;
    n += (await this.db.execute("DELETE FROM incidents WHERE workspace_id = ? AND demo = 1", [ws])).affectedRows;
    return n;
  }
}
