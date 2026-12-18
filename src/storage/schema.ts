/**
 * The relational schema, defined once as data and rendered per SQL dialect.
 * Forge SQL (MySQL-compatible) runs it in production; SQLite runs the same
 * schema and queries in the integration tests.
 *
 * Every table leads with workspace_id: all keys and indexes are tenant-scoped.
 * Derived tables (payments, findings, incidents) are rebuilt by the engine;
 * human decisions live in their own table so a rebuild never loses them.
 */

export type ColType = "id" | "short" | "text" | "doc" | "int" | "bool" | "ts" | "decimal";

export interface Column {
  name: string;
  type: ColType;
  nullable?: boolean;
}

export interface Table {
  name: string;
  columns: Column[];
  primaryKey: string[];
  indexes: Array<{ name: string; columns: string[] }>;
  /** Logical references, documented and enforced by the repository (Forge SQL has no cross-statement FK guarantees). */
  references?: Array<{ column: string; table: string; column2: string }>;
}

const ws: Column = { name: "workspace_id", type: "id" };
const id: Column = { name: "id", type: "id" };
const demo: Column = { name: "demo", type: "bool" };
const doc: Column = { name: "doc", type: "doc" };

export const TABLES: Table[] = [
  {
    name: "data_sources",
    columns: [ws, id, { name: "kind", type: "short" }, { name: "created_at", type: "ts" }, demo, doc],
    primaryKey: ["workspace_id", "id"],
    indexes: [],
  },
  {
    name: "import_jobs",
    columns: [ws, id, { name: "source_id", type: "id" }, { name: "created_at", type: "ts" }, demo, doc],
    primaryKey: ["workspace_id", "id"],
    indexes: [{ name: "idx_import_jobs_created", columns: ["workspace_id", "created_at"] }],
    references: [{ column: "source_id", table: "data_sources", column2: "id" }],
  },
  {
    name: "raw_events",
    columns: [
      ws,
      id,
      { name: "source_id", type: "id" },
      { name: "import_job_id", type: "id", nullable: true },
      { name: "format", type: "short" },
      { name: "sha256", type: "short" },
      { name: "received_at", type: "ts" },
      demo,
      { name: "payload", type: "doc" },
    ],
    primaryKey: ["workspace_id", "id"],
    indexes: [{ name: "idx_raw_events_job", columns: ["workspace_id", "import_job_id"] }],
    references: [
      { column: "source_id", table: "data_sources", column2: "id" },
      { column: "import_job_id", table: "import_jobs", column2: "id" },
    ],
  },
  {
    name: "canonical_events",
    columns: [
      ws,
      id,
      { name: "raw_event_id", type: "id" },
      { name: "normalization_version", type: "int" },
      { name: "provider", type: "short" },
      { name: "stage", type: "short" },
      { name: "status", type: "short" },
      { name: "occurred_at", type: "ts" },
      { name: "ingested_at", type: "ts" },
      demo,
      doc,
    ],
    primaryKey: ["workspace_id", "id"],
    indexes: [
      { name: "idx_events_occurred", columns: ["workspace_id", "occurred_at"] },
      { name: "idx_events_raw", columns: ["workspace_id", "raw_event_id"] },
    ],
    references: [{ column: "raw_event_id", table: "raw_events", column2: "id" }],
  },
  {
    name: "ledger_entries",
    columns: [ws, id, { name: "payment_ref", type: "short" }, { name: "posted_at", type: "ts" }, demo, doc],
    primaryKey: ["workspace_id", "id"],
    indexes: [{ name: "idx_ledger_payment", columns: ["workspace_id", "payment_ref"] }],
  },
  {
    name: "engineering_changes",
    columns: [ws, id, { name: "kind", type: "short" }, { name: "service", type: "short" }, { name: "occurred_at", type: "ts" }, demo, doc],
    primaryKey: ["workspace_id", "id"],
    indexes: [{ name: "idx_changes_time", columns: ["workspace_id", "occurred_at"] }],
  },
  {
    name: "payments",
    columns: [
      ws,
      id,
      { name: "state", type: "short" },
      { name: "provider", type: "short" },
      { name: "source_currency", type: "short", nullable: true },
      { name: "destination_currency", type: "short", nullable: true },
      { name: "network", type: "short", nullable: true },
      { name: "corridor", type: "short", nullable: true },
      { name: "first_event_at", type: "ts" },
      { name: "last_event_at", type: "ts" },
      { name: "amount_currency", type: "short", nullable: true },
      { name: "amount_minor", type: "decimal", nullable: true },
      { name: "search_text", type: "text" },
      demo,
      { name: "summary", type: "doc" },
      doc,
    ],
    primaryKey: ["workspace_id", "id"],
    indexes: [
      { name: "idx_payments_state", columns: ["workspace_id", "state"] },
      { name: "idx_payments_provider", columns: ["workspace_id", "provider"] },
      { name: "idx_payments_last", columns: ["workspace_id", "last_event_at"] },
    ],
  },
  {
    name: "reconciliation_runs",
    columns: [ws, id, { name: "completed_at", type: "ts" }, doc],
    primaryKey: ["workspace_id", "id"],
    indexes: [{ name: "idx_runs_completed", columns: ["workspace_id", "completed_at"] }],
  },
  {
    name: "reconciliation_findings",
    columns: [
      ws,
      id,
      { name: "run_id", type: "id" },
      { name: "payment_id", type: "id" },
      { name: "rule_id", type: "short" },
      { name: "severity", type: "short" },
      { name: "severity_rank", type: "int" },
      { name: "status", type: "short" },
      demo,
      doc,
    ],
    primaryKey: ["workspace_id", "id"],
    indexes: [
      { name: "idx_findings_payment", columns: ["workspace_id", "payment_id"] },
      { name: "idx_findings_severity", columns: ["workspace_id", "severity_rank"] },
    ],
    references: [
      { column: "run_id", table: "reconciliation_runs", column2: "id" },
      { column: "payment_id", table: "payments", column2: "id" },
    ],
  },
  {
    name: "incidents",
    columns: [ws, id, { name: "onset_at", type: "ts" }, { name: "severity", type: "short" }, demo, doc],
    primaryKey: ["workspace_id", "id"],
    indexes: [{ name: "idx_incidents_onset", columns: ["workspace_id", "onset_at"] }],
  },
  {
    name: "incident_payments",
    columns: [ws, { name: "incident_id", type: "id" }, { name: "payment_id", type: "id" }],
    primaryKey: ["workspace_id", "incident_id", "payment_id"],
    indexes: [{ name: "idx_incident_payments_payment", columns: ["workspace_id", "payment_id"] }],
    references: [
      { column: "incident_id", table: "incidents", column2: "id" },
      { column: "payment_id", table: "payments", column2: "id" },
    ],
  },
  {
    name: "decisions",
    columns: [ws, { name: "target_id", type: "id" }, { name: "target_type", type: "short" }, { name: "decided_at", type: "ts" }, doc],
    primaryKey: ["workspace_id", "target_id"],
    indexes: [],
  },
  {
    name: "atlassian_links",
    columns: [ws, id, { name: "target_type", type: "short" }, { name: "target_id", type: "id" }, { name: "jira_key", type: "short" }, { name: "created_at", type: "ts" }, doc],
    primaryKey: ["workspace_id", "id"],
    indexes: [
      { name: "idx_links_jira", columns: ["workspace_id", "jira_key"] },
      { name: "idx_links_target", columns: ["workspace_id", "target_id"] },
    ],
  },
  {
    name: "audit_events",
    columns: [ws, id, { name: "at", type: "ts" }, { name: "action", type: "short" }, { name: "actor", type: "short" }, doc],
    primaryKey: ["workspace_id", "id"],
    indexes: [{ name: "idx_audit_at", columns: ["workspace_id", "at"] }],
  },
  {
    name: "workspace_settings",
    columns: [ws, doc],
    primaryKey: ["workspace_id"],
    indexes: [],
  },
  {
    name: "investigation_reports",
    columns: [ws, id, { name: "generated_at", type: "ts" }, demo, doc],
    primaryKey: ["workspace_id", "id"],
    indexes: [{ name: "idx_reports_generated", columns: ["workspace_id", "generated_at"] }],
  },
  {
    name: "webhook_deliveries",
    columns: [ws, { name: "delivery_id", type: "id" }, { name: "received_at", type: "ts" }],
    primaryKey: ["workspace_id", "delivery_id"],
    indexes: [{ name: "idx_deliveries_received", columns: ["workspace_id", "received_at"] }],
  },
  {
    name: "workspace_meta",
    columns: [ws, { name: "meta_key", type: "short" }, { name: "meta_value", type: "text" }],
    primaryKey: ["workspace_id", "meta_key"],
    indexes: [],
  },
];

export type Dialect = "mysql" | "sqlite";

function colSql(c: Column, d: Dialect): string {
  const t: Record<ColType, [string, string]> = {
    id: ["VARCHAR(160)", "TEXT"],
    short: ["VARCHAR(255)", "TEXT"],
    text: ["TEXT", "TEXT"],
    doc: ["LONGTEXT", "TEXT"],
    int: ["INT", "INTEGER"],
    bool: ["TINYINT(1)", "INTEGER"],
    ts: ["VARCHAR(32)", "TEXT"],
    decimal: ["DECIMAL(65,0)", "NUMERIC"],
  };
  const [my, lite] = t[c.type];
  return `${c.name} ${d === "mysql" ? my : lite}${c.nullable ? " NULL" : " NOT NULL"}`;
}

/** Ordered migrations. Names are stable: never edit a shipped migration, add a new one. */
export function migrations(d: Dialect): Array<{ name: string; sql: string }> {
  const out: Array<{ name: string; sql: string }> = [];
  for (const t of TABLES) {
    const cols = t.columns.map((c) => `  ${colSql(c, d)}`);
    cols.push(`  PRIMARY KEY (${t.primaryKey.join(", ")})`);
    out.push({ name: `v001_create_${t.name}`, sql: `CREATE TABLE IF NOT EXISTS ${t.name} (\n${cols.join(",\n")}\n)` });
    for (const ix of t.indexes) {
      out.push({ name: `v001_index_${ix.name}`, sql: `CREATE INDEX ${d === "sqlite" ? "IF NOT EXISTS " : ""}${ix.name} ON ${t.name} (${ix.columns.join(", ")})` });
    }
  }
  return out;
}

export function table(name: string): Table {
  const t = TABLES.find((x) => x.name === name);
  if (!t) throw new Error(`Unknown table ${name}`);
  return t;
}
