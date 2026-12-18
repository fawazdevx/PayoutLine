/**
 * Financial Evidence Graph. Every edge carries how it is known:
 *  - verified:   a shared exact identifier in the source records (payment id, provider ref, tx hash) or a link a person made
 *  - inferred:   deterministic derivation from evidence (statistical cohort membership, same service and version)
 *  - suggested:  a hypothesis (a deployment that may explain a cohort); never a conclusion
 *  - unresolved: something that should exist and was not found (a missing stage)
 */

import { format, fromJSON } from "../../domain/money";
import type { AtlassianLink, EdgeStatus, EngineeringChange, EvidenceGraph, GraphEdge, GraphNode, Incident, LedgerEntry, NodeType, Payment, ReconciliationFinding } from "../../domain/types";
import { STAGE_LABEL } from "../../domain/types";

class Builder {
  nodes = new Map<string, GraphNode>();
  edges = new Map<string, GraphEdge>();
  node(id: string, type: NodeType, label: string, meta: GraphNode["meta"] = {}): string {
    if (!this.nodes.has(id)) this.nodes.set(id, { id, type, label, meta });
    return id;
  }
  edge(source: string, target: string, relation: string, status: EdgeStatus, reason: string, evidence: string[]): void {
    const id = `${source}|${relation}|${target}`;
    if (!this.edges.has(id)) this.edges.set(id, { id, source, target, relation, status, reason, evidence: [...new Set(evidence)].slice(0, 20) });
  }
  build(): EvidenceGraph {
    return { nodes: [...this.nodes.values()], edges: [...this.edges.values()] };
  }
}

const money = (m?: { amount: string; currency: string }) => (m ? format(fromJSON(m)) : undefined);

function linkReason(p: Payment, e: Payment["events"][number]): string {
  if (e.refs.paymentId && p.refs.paymentIds.includes(e.refs.paymentId)) return `Event carries payment id ${e.refs.paymentId}`;
  if (e.refs.providerRef && p.refs.providerRefs.includes(e.refs.providerRef)) return `Event carries provider reference ${e.refs.providerRef}`;
  if (e.refs.endToEndRef) return `Event carries end-to-end reference ${e.refs.endToEndRef}`;
  if (e.refs.txHash) return `Event carries transaction hash ${e.refs.txHash.slice(0, 12)}…`;
  if (e.refs.ledgerRef) return `Event carries ledger reference ${e.refs.ledgerRef}`;
  return "Event shares a reference with this payment";
}

function addPayment(b: Builder, p: Payment, opts: { detail: boolean }) {
  const pid = b.node(`payment:${p.id}`, "payment", p.id, { state: p.state, amount: money(p.originalAmount), provider: p.provider, corridor: p.corridor, demo: p.demo });
  const prov = b.node(`provider:${p.provider}`, "provider", p.provider);
  b.edge(
    pid,
    prov,
    "processed_by",
    "verified",
    `Provider named on ${p.events.filter((e) => e.provider === p.provider).length} of this payment's events`,
    p.events.filter((e) => e.provider === p.provider).map((e) => e.eventId),
  );
  const route = b.node(`route:${p.route}`, "route", p.route);
  b.edge(pid, route, "follows_route", p.events.length ? "verified" : "inferred", "Route reported on the payment's events", []);
  if (p.customerRef) {
    const c = b.node(`customer:${p.customerRef}`, "customer", p.customerRef, { pseudonymized: true });
    b.edge(
      pid,
      c,
      "for_customer",
      "verified",
      "Pseudonymized customer identifier on the funding event",
      p.events.filter((e) => e.stage === "funding").map((e) => e.eventId),
    );
  }
  for (const tx of p.refs.txHashes) {
    const t = b.node(`tx:${tx}`, "blockchain_tx", `${tx.slice(0, 10)}…`, { hash: tx, network: p.network });
    b.edge(
      pid,
      t,
      "settled_on_chain",
      "verified",
      "Transaction hash reported on the settlement event",
      p.events.filter((e) => e.refs.txHash === tx).map((e) => e.eventId),
    );
  }
  if (!opts.detail) return;
  for (const leg of p.legs) {
    if (leg.state === "missing") {
      if (!leg.expected) continue;
      const m = b.node(`missing:${p.id}:${leg.stage}`, "leg", `${STAGE_LABEL[leg.stage]} (missing)`, { missing: true, stage: leg.stage });
      b.edge(pid, m, "expected_stage", "unresolved", `The ${p.route} route expects ${STAGE_LABEL[leg.stage].toLowerCase()} and no event for it was received`, []);
      continue;
    }
    const lid = b.node(`leg:${p.id}:${leg.stage}`, "leg", STAGE_LABEL[leg.stage], { state: leg.state, attempts: leg.attempts.length, amount: money(leg.amount) });
    b.edge(
      pid,
      lid,
      "has_leg",
      "verified",
      "Reconstructed from events that carry this payment's references",
      leg.attempts.flatMap((a) => a.eventIds),
    );
    for (const e of p.events.filter((x) => x.stage === leg.stage)) {
      const eid = b.node(`event:${e.eventId}`, "event", `${e.status}${e.duplicateOf ? " (duplicate)" : ""}`, {
        stage: e.stage,
        occurredAt: e.occurredAt,
        ingestedAt: e.ingestedAt,
        source: e.source,
        sourceEventId: e.sourceEventId,
        duplicate: !!e.duplicateOf,
        error: e.errorCode,
      });
      b.edge(lid, eid, "evidenced_by", "verified", linkReason(p, e), [e.eventId, e.rawEventId]);
    }
  }
}

export interface GraphInput {
  payments: Payment[];
  findings: ReconciliationFinding[];
  ledger: LedgerEntry[];
  changes: EngineeringChange[];
  incidents: Incident[];
  links: AtlassianLink[];
}

/** Graph centred on one payment: its legs, events, ledger, findings, incidents and links. */
export function paymentGraph(paymentId: string, input: GraphInput): EvidenceGraph {
  const b = new Builder();
  const p = input.payments.find((x) => x.id === paymentId);
  if (!p) return b.build();
  addPayment(b, p, { detail: true });
  const pid = `payment:${p.id}`;
  const refs = new Set([...p.refs.paymentIds, ...p.refs.ledgerRefs, p.id]);
  for (const l of input.ledger.filter((x) => refs.has(x.paymentRef))) {
    const lid = b.node(`ledger:${l.id}`, "ledger", `${l.entryRef} ${l.direction} ${money(l.amount)}`, { account: l.account, entryType: l.entryType, postedAt: l.postedAt });
    b.edge(pid, lid, "posted_as", "verified", `Ledger entry references ${l.paymentRef}`, [l.id, l.rawEventId]);
  }
  for (const f of input.findings.filter((x) => x.paymentId === p.id)) {
    const fid = b.node(`finding:${f.id}`, "finding", f.title, { rule: f.ruleId, severity: f.severity, status: f.status });
    b.edge(fid, pid, "flags", "verified", `Deterministic rule ${f.ruleId} evaluated this payment's records`, f.sourceRecordIds);
  }
  for (const inc of input.incidents.filter((i) => i.paymentIds.includes(p.id))) {
    addIncident(b, inc, input, { withPayments: false });
    b.edge(`incident:${inc.id}`, pid, "includes", "inferred", "Cohort membership: same failure signature and the cohort's distinguishing attribute values", []);
  }
  addLinks(b, input.links, new Set([p.id]));
  return b.build();
}

function addIncident(b: Builder, inc: Incident, input: GraphInput, opts: { withPayments: boolean }) {
  const iid = b.node(`incident:${inc.id}`, "incident", inc.title, { severity: inc.severity, status: inc.status, payments: inc.paymentIds.length });
  for (const s of inc.suspected) {
    if (s.attribute === "provider")
      b.edge(iid, b.node(`provider:${s.value}`, "provider", s.value), "concentrated_in", "inferred", `All cohort payments share provider ${s.value}; over-represented against the baseline`, []);
    if (s.attribute === "webhookProcessor") {
      const svc = b.node(`service:${s.value}`, "service", s.value);
      b.edge(iid, svc, "concentrated_in", "inferred", `All cohort payments were processed by ${s.value}; over-represented against the baseline`, []);
    }
  }
  const changes = new Map(input.changes.map((c) => [c.id, c]));
  for (const h of inc.hypotheses) {
    for (const cid of h.relatedChangeIds) {
      const c = changes.get(cid);
      if (!c) continue;
      const nid = addChange(b, c);
      if (c.kind === "deployment") b.edge(iid, nid, "possibly_caused_by", "suggested", `Hypothesis (${h.strength}, score ${h.score}): ${h.title}. Not verified.`, [h.id]);
      // Changes in the same service and version are linked to the deployment as inferred.
      if (c.kind === "deployment") {
        for (const other of input.changes) {
          if (other.id === c.id || other.service !== c.service || other.version !== c.version) continue;
          const oid = addChange(b, other);
          b.edge(nid, oid, "ships", "inferred", `Same service (${c.service}) and version (${c.version ?? "?"})`, [c.id, other.id]);
        }
      }
    }
  }
  if (opts.withPayments) {
    for (const p of input.payments.filter((x) => inc.paymentIds.includes(x.id))) {
      addPayment(b, p, { detail: false });
      b.edge(iid, `payment:${p.id}`, "includes", "inferred", "Cohort membership: same failure signature and the cohort's distinguishing attribute values", []);
    }
  }
}

function addChange(b: Builder, c: EngineeringChange): string {
  const type: NodeType = c.kind === "pull_request" ? "pull_request" : c.kind === "commit" ? "commit" : "deployment";
  const id = b.node(`change:${c.id}`, type, c.title, { service: c.service, version: c.version, at: c.occurredAt, author: c.author, origin: c.origin, kind: c.kind });
  if (c.jiraKey) {
    const j = b.node(`jira:${c.jiraKey}`, "jira", c.jiraKey, { demo: c.demo });
    b.edge(id, j, "tracked_in", "verified", `The ${c.origin === "demo" ? "demo " : ""}${c.kind.replace("_", " ")} record names ${c.jiraKey}`, [c.id]);
  }
  return id;
}

function addLinks(b: Builder, links: AtlassianLink[], targetIds: Set<string>) {
  for (const l of links.filter((x) => targetIds.has(x.targetId))) {
    const j = b.node(`jira:${l.jiraKey}`, "jira", l.jiraKey, { url: l.jiraUrl });
    b.edge(`${l.targetType}:${l.targetId}`, j, l.relation, "verified", `Linked by ${l.createdBy} at ${l.createdAt}`, [l.id]);
  }
}

/** Graph centred on an incident: cohort payments, concentrated attributes, candidate changes. */
export function incidentGraph(incidentId: string, input: GraphInput): EvidenceGraph {
  const b = new Builder();
  const inc = input.incidents.find((i) => i.id === incidentId);
  if (!inc) return b.build();
  addIncident(b, inc, input, { withPayments: true });
  addLinks(b, input.links, new Set([inc.id]));
  return b.build();
}
