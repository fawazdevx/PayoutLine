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

interface WorkspaceData {
  sources: Map<string, DataSource>;
  jobs: Map<string, ImportJob>;
  raw: Map<string, RawEvent>;
  events: Map<string, CanonicalEvent>;
  ledger: Map<string, LedgerEntry>;
  changes: Map<string, EngineeringChange>;
  payments: Map<string, Payment>;
  runs: ReconciliationRun[];
  findings: Map<string, ReconciliationFinding>;
  incidents: Map<string, Incident>;
  links: AtlassianLink[];
  decisions: Map<string, Decision>;
  audit: AuditEvent[];
  settings?: WorkspaceSettings;
  reports: Map<string, InvestigationReport>;
  deliveries: Map<string, string>;
  meta: Map<string, string>;
}

const clone = <T>(v: T): T => structuredClone(v);

/** In-process store used by tests and the local harness. Same contract as the Forge SQL store. */
export class MemoryRepository implements Repository {
  readonly kind = "memory" as const;
  private data = new Map<string, WorkspaceData>();

  private ws(ws: string): WorkspaceData {
    let d = this.data.get(ws);
    if (!d) {
      d = {
        sources: new Map(),
        jobs: new Map(),
        raw: new Map(),
        events: new Map(),
        ledger: new Map(),
        changes: new Map(),
        payments: new Map(),
        runs: [],
        findings: new Map(),
        incidents: new Map(),
        links: [],
        decisions: new Map(),
        audit: [],
        reports: new Map(),
        deliveries: new Map(),
        meta: new Map(),
      };
      this.data.set(ws, d);
    }
    return d;
  }

  async upsertSource(s: DataSource) {
    this.ws(s.workspaceId).sources.set(s.id, clone(s));
  }
  async listSources(ws: string) {
    return [...this.ws(ws).sources.values()].map(clone).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  }

  async saveImportJob(job: ImportJob) {
    this.ws(job.workspaceId).jobs.set(job.id, clone(job));
  }
  async listImportJobs(ws: string, limit = 50) {
    return [...this.ws(ws).jobs.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, limit)
      .map(clone);
  }

  async insertRawEvents(ws: string, raws: RawEvent[]) {
    const d = this.ws(ws);
    const inserted = new Set<string>();
    for (const r of raws) {
      if (r.workspaceId !== ws) throw new Error("Workspace mismatch on raw event");
      if (d.raw.has(r.id)) continue;
      d.raw.set(r.id, clone(r));
      inserted.add(r.id);
    }
    return inserted;
  }
  async getRawEvents(ws: string, ids: string[]) {
    const d = this.ws(ws);
    return ids
      .map((id) => d.raw.get(id))
      .filter((r): r is RawEvent => !!r)
      .map(clone);
  }

  async listRawEventsByJob(ws: string, jobId: string) {
    return [...this.ws(ws).raw.values()].filter((r) => r.importJobId === jobId).map(clone);
  }

  async existingEventIds(ws: string, ids: string[]) {
    const d = this.ws(ws);
    return new Set(ids.filter((id) => d.events.has(id)));
  }
  async putCanonicalEvents(ws: string, events: CanonicalEvent[]) {
    const d = this.ws(ws);
    for (const e of events) {
      if (e.workspaceId !== ws) throw new Error("Workspace mismatch on canonical event");
      const cur = d.events.get(e.id);
      if (!cur || e.normalizationVersion > cur.normalizationVersion) d.events.set(e.id, clone(e));
    }
  }
  async listCanonicalEvents(ws: string) {
    return [...this.ws(ws).events.values()].map(clone);
  }
  async getCanonicalEvents(ws: string, ids: string[]) {
    const d = this.ws(ws);
    return ids
      .map((id) => d.events.get(id))
      .filter((e): e is CanonicalEvent => !!e)
      .map(clone);
  }

  async putLedgerEntries(ws: string, entries: LedgerEntry[]) {
    const d = this.ws(ws);
    for (const e of entries) if (!d.ledger.has(e.id)) d.ledger.set(e.id, clone(e));
  }
  async listLedgerEntries(ws: string) {
    return [...this.ws(ws).ledger.values()].map(clone);
  }

  async putChanges(ws: string, changes: EngineeringChange[]) {
    const d = this.ws(ws);
    for (const c of changes) d.changes.set(c.id, clone(c));
  }
  async listChanges(ws: string) {
    return [...this.ws(ws).changes.values()].map(clone).sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : 1));
  }

  async replacePayments(ws: string, payments: Payment[]) {
    const d = this.ws(ws);
    d.payments = new Map(payments.map((p) => [p.id, clone(p)]));
  }
  async getPayment(ws: string, id: string) {
    const p = this.ws(ws).payments.get(id);
    return p ? clone(p) : undefined;
  }
  async getPayments(ws: string, ids: string[]) {
    const d = this.ws(ws);
    return ids
      .map((id) => d.payments.get(id))
      .filter((p): p is Payment => !!p)
      .map(clone);
  }
  async listAllPayments(ws: string) {
    return [...this.ws(ws).payments.values()].map(clone);
  }

  async queryPayments(ws: string, q: PaymentQuery): Promise<Page<PaymentSummary>> {
    const d = this.ws(ws);
    const findingCounts = new Map<string, number>();
    for (const f of d.findings.values()) findingCounts.set(f.paymentId, (findingCounts.get(f.paymentId) ?? 0) + 1);
    const incidentOf = new Map<string, string[]>();
    for (const inc of d.incidents.values()) for (const pid of inc.paymentIds) incidentOf.set(pid, [...(incidentOf.get(pid) ?? []), inc.id]);

    let allowed: Set<string> | undefined;
    if (q.incidentId) allowed = new Set(d.incidents.get(q.incidentId)?.paymentIds ?? []);
    if (q.jiraKey) {
      const key = q.jiraKey.toUpperCase();
      const ids = new Set<string>();
      for (const l of d.links.filter((x) => x.jiraKey === key)) {
        if (l.targetType === "payment") ids.add(l.targetId);
        if (l.targetType === "incident") for (const pid of d.incidents.get(l.targetId)?.paymentIds ?? []) ids.add(pid);
      }
      allowed = allowed ? new Set([...allowed].filter((x) => ids.has(x))) : ids;
    }
    const text = q.text?.trim().toLowerCase();
    let rows = [...d.payments.values()].filter((p) => {
      if (allowed && !allowed.has(p.id)) return false;
      if (q.provider && p.provider !== q.provider) return false;
      if (q.currency && p.sourceCurrency !== q.currency && p.destinationCurrency !== q.currency) return false;
      if (q.network && p.network !== q.network) return false;
      if (q.corridor && p.corridor !== q.corridor) return false;
      if (q.states && q.states.length > 0 && !q.states.includes(p.state)) return false;
      if (q.from && p.lastEventAt < q.from) return false;
      if (q.to && p.firstEventAt > q.to) return false;
      if (text && !searchText(p).includes(text)) return false;
      return true;
    });
    rows = sortPayments(rows, q.sort ?? "lastEventAt", q.dir ?? "desc");
    const { limit, offset } = clampPage(q);
    return {
      total: rows.length,
      items: rows.slice(offset, offset + limit).map((p) => toSummary(clone(p), findingCounts.get(p.id) ?? 0, incidentOf.get(p.id) ?? [])),
    };
  }

  async saveReconciliation(ws: string, run: ReconciliationRun, findings: ReconciliationFinding[]) {
    const d = this.ws(ws);
    const prior = d.findings;
    d.runs.push(clone(run));
    d.findings = new Map(
      findings.map((f) => {
        // Human triage status survives a rerun of the same finding.
        const old = prior.get(f.id);
        return [f.id, clone(old && old.status !== "open" ? { ...f, status: old.status } : f)];
      }),
    );
  }
  async latestRun(ws: string) {
    const runs = this.ws(ws).runs;
    const r = [...runs].sort((a, b) => (a.completedAt < b.completedAt ? 1 : -1))[0];
    return r ? clone(r) : undefined;
  }
  async listRuns(ws: string, limit = 20) {
    return [...this.ws(ws).runs]
      .sort((a, b) => (a.completedAt < b.completedAt ? 1 : -1))
      .slice(0, limit)
      .map(clone);
  }
  async queryFindings(ws: string, q: FindingQuery) {
    const rows = [...this.ws(ws).findings.values()]
      .filter((f) => (!q.paymentId || f.paymentId === q.paymentId) && (!q.ruleId || f.ruleId === q.ruleId) && (!q.severity || f.severity === q.severity) && (!q.status || f.status === q.status))
      .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || (a.paymentId < b.paymentId ? -1 : a.paymentId > b.paymentId ? 1 : a.id < b.id ? -1 : 1));
    const { limit, offset } = clampPage(q);
    return { total: rows.length, items: rows.slice(offset, offset + limit).map(clone) };
  }
  async updateFindingStatus(ws: string, id: string, status: ReconciliationFinding["status"]) {
    const f = this.ws(ws).findings.get(id);
    if (!f) return false;
    f.status = status;
    return true;
  }

  async replaceIncidents(ws: string, incidents: Incident[]) {
    this.ws(ws).incidents = new Map(incidents.map((i) => [i.id, clone(i)]));
  }
  async listIncidents(ws: string) {
    return [...this.ws(ws).incidents.values()].map(clone).sort((a, b) => (a.onsetAt < b.onsetAt ? 1 : -1));
  }
  async getIncident(ws: string, id: string) {
    const i = this.ws(ws).incidents.get(id);
    return i ? clone(i) : undefined;
  }
  async saveIncident(ws: string, incident: Incident) {
    this.ws(ws).incidents.set(incident.id, clone(incident));
  }

  async saveDecision(dec: Decision) {
    this.ws(dec.workspaceId).decisions.set(dec.targetId, clone(dec));
  }
  async listDecisions(ws: string) {
    return [...this.ws(ws).decisions.values()].map(clone);
  }

  async saveLink(link: AtlassianLink) {
    const d = this.ws(link.workspaceId);
    if (!d.links.some((l) => l.targetId === link.targetId && l.jiraKey === link.jiraKey)) d.links.push(clone(link));
  }
  async listLinks(ws: string, filter?: { targetId?: string; jiraKey?: string }) {
    return this.ws(ws)
      .links.filter((l) => (!filter?.targetId || l.targetId === filter.targetId) && (!filter?.jiraKey || l.jiraKey === filter.jiraKey.toUpperCase()))
      .map(clone);
  }

  async appendAudit(e: AuditEvent) {
    this.ws(e.workspaceId).audit.push(clone(e));
  }
  async listAudit(ws: string, limit = 100) {
    return [...this.ws(ws).audit].reverse().slice(0, limit).map(clone);
  }

  async getSettings(ws: string) {
    const s = this.ws(ws).settings;
    return s ? clone(s) : undefined;
  }
  async saveSettings(ws: string, s: WorkspaceSettings) {
    this.ws(ws).settings = clone(s);
  }

  async saveReport(r: InvestigationReport) {
    this.ws(r.workspaceId).reports.set(r.id, clone(r));
  }
  async getReport(ws: string, id: string) {
    const r = this.ws(ws).reports.get(id);
    return r ? clone(r) : undefined;
  }
  async listReports(ws: string, limit = 50) {
    return [...this.ws(ws).reports.values()]
      .sort((a, b) => (a.generatedAt < b.generatedAt ? 1 : -1))
      .slice(0, limit)
      .map(clone);
  }

  async recordDelivery(ws: string, deliveryId: string, at: string) {
    const d = this.ws(ws);
    if (d.deliveries.has(deliveryId)) return false;
    d.deliveries.set(deliveryId, at);
    return true;
  }

  async forgetDelivery(ws: string, deliveryId: string) {
    this.ws(ws).deliveries.delete(deliveryId);
  }

  async getMeta(ws: string, key: string) {
    return this.ws(ws).meta.get(key);
  }
  async setMeta(ws: string, key: string, value: string) {
    this.ws(ws).meta.set(key, value);
  }

  async deleteDemoData(ws: string) {
    const d = this.ws(ws);
    let n = 0;
    const purge = <T extends { demo: boolean }>(m: Map<string, T>) => {
      for (const [k, v] of m) {
        if (v.demo) {
          m.delete(k);
          n++;
        }
      }
    };
    purge(d.sources);
    purge(d.jobs);
    purge(d.raw);
    purge(d.events);
    purge(d.ledger);
    purge(d.changes);
    purge(d.payments);
    purge(d.findings);
    purge(d.incidents);
    purge(d.reports);
    return n;
  }
}

export function sortPayments(rows: Payment[], sort: NonNullable<PaymentQuery["sort"]>, dir: "asc" | "desc"): Payment[] {
  const m = dir === "asc" ? 1 : -1;
  const key = (p: Payment): [string, bigint | string] => {
    switch (sort) {
      case "amount":
        return [p.currentAmount?.currency ?? "", BigInt(p.currentAmount?.amount ?? "0")];
      case "firstEventAt":
        return ["", p.firstEventAt];
      case "state":
        return ["", p.state];
      case "provider":
        return ["", p.provider];
      case "id":
        return ["", p.id];
      default:
        return ["", p.lastEventAt];
    }
  };
  return [...rows].sort((a, b) => {
    const [ga, va] = key(a);
    const [gb, vb] = key(b);
    if (ga !== gb) return (ga < gb ? -1 : 1) * m;
    if (va !== vb) return (va < vb ? -1 : 1) * m;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
