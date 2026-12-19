import { format, fromJSON, MoneyBag, type MoneyJSON } from "../domain/money";
import { type ExposureCategory, PAYMENT_STATES, type Payment, type PaymentState, PROBLEM_STATES, SEVERITY_RANK, type Severity } from "../domain/types";
import { categoryTotals, computeExposure, EXPOSURE_LABEL } from "../engine/exposure";
import { incidentGraph, paymentGraph } from "../engine/graph";
import { leadingHypothesis } from "../engine/incidents/hypotheses";
import { RULES } from "../engine/reconciliation";
import { maskWallet } from "../security/masking";
import { untrusted } from "../security/untrusted";
import type { FindingQuery, PaymentQuery, PaymentSummary } from "../storage/repository";
import { allFindings, getSettings, roleOf, type ServiceContext, ServiceError } from "./context";
import { lifecycleRail } from "./lifecycle";
import { analysisClock, LAST_REBUILD_KEY, type RebuildSummary } from "./pipeline";

const bagToList = (bag: MoneyBag): Array<MoneyJSON & { count: number }> => bag.toJSON();

async function lastRebuild(ctx: ServiceContext): Promise<RebuildSummary | undefined> {
  const raw = await ctx.repo.getMeta(ctx.workspaceId, LAST_REBUILD_KEY);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as RebuildSummary;
  } catch {
    return undefined;
  }
}

function reliability(payments: Payment[], key: (p: Payment) => string | undefined) {
  const groups = new Map<string, Payment[]>();
  for (const p of payments) {
    const k = key(p);
    if (!k) continue;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  return [...groups.entries()]
    .map(([name, ps]) => {
      const byState = Object.fromEntries(PAYMENT_STATES.map((s) => [s, 0])) as Record<PaymentState, number>;
      for (const p of ps) byState[p.state]++;
      const settled = ps.filter((p) => p.state !== "in_flight").length;
      const durations = ps
        .filter((p) => p.state === "completed")
        .map((p) => Math.round((Date.parse(p.lastEventAt) - Date.parse(p.firstEventAt)) / 1000))
        .sort((a, b) => a - b);
      const median = durations.length ? durations[Math.floor(durations.length / 2)] : undefined;
      return {
        name,
        total: ps.length,
        byState,
        problems: ps.filter((p) => PROBLEM_STATES.has(p.state)).length,
        /** Completed out of payments that are no longer in flight, as "n/d". */
        completionRate: settled ? `${byState.completed}/${settled}` : "0/0",
        completionPct: settled ? ((byState.completed * 1000) / settled / 10).toFixed(1) : undefined,
        medianCompletionSeconds: median,
      };
    })
    .sort((a, b) => b.problems - a.problems || b.total - a.total || (a.name < b.name ? -1 : 1));
}

/** Command Center: every number links to the query that produced it. */
export async function commandCenter(ctx: ServiceContext) {
  const ws = ctx.workspaceId;
  const [payments, incidents, run, sources, jobs, auditLog, clock, rebuild] = await Promise.all([
    ctx.repo.listAllPayments(ws),
    ctx.repo.listIncidents(ws),
    ctx.repo.latestRun(ws),
    ctx.repo.listSources(ws),
    ctx.repo.listImportJobs(ws, 20),
    ctx.repo.listAudit(ws, 12),
    analysisClock(ctx),
    lastRebuild(ctx),
  ]);
  const findings = await allFindings(ctx);
  const openFindings = findings.filter((f) => f.status === "open");

  const states = Object.fromEntries(PAYMENT_STATES.map((s) => [s, { count: 0, amounts: new MoneyBag() }])) as Record<PaymentState, { count: number; amounts: MoneyBag }>;
  for (const p of payments) {
    states[p.state].count++;
    if (p.originalAmount) states[p.state].amounts.add(fromJSON(p.originalAmount));
  }
  const exposure = computeExposure(payments, findings);
  const categories = (Object.keys(EXPOSURE_LABEL) as ExposureCategory[]).map((c) => {
    const lines = exposure.lines.filter((l) => l.category === c);
    return { category: c, label: EXPOSURE_LABEL[c], count: new Set(lines.flatMap((l) => l.paymentIds)).size, amounts: categoryTotals(exposure, c) };
  });

  const severity: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of openFindings) severity[f.severity]++;

  // Hourly series by the hour each payment started (analysis clock, UTC).
  const hours = new Map<string, { hour: string; started: number; problems: number }>();
  for (const p of payments) {
    const h = `${p.firstEventAt.slice(0, 13)}:00Z`;
    const row = hours.get(h) ?? { hour: h, started: 0, problems: 0 };
    row.started++;
    if (PROBLEM_STATES.has(p.state)) row.problems++;
    hours.set(h, row);
  }

  const events = payments.flatMap((p) => p.events);
  const latestIngest = events.reduce<string | undefined>((m, e) => (!m || e.ingestedAt > m ? e.ingestedAt : m), undefined);
  const latestOccurred = events.reduce<string | undefined>((m, e) => (!m || e.occurredAt > m ? e.occurredAt : m), undefined);

  return {
    demo: payments.some((p) => p.demo),
    asOf: clock.asOf,
    demoClock: clock.demoClock,
    empty: payments.length === 0,
    totals: {
      payments: payments.length,
      problems: payments.filter((p) => PROBLEM_STATES.has(p.state)).length,
      byState: PAYMENT_STATES.map((s) => ({ state: s, count: states[s].count, amounts: bagToList(states[s].amounts) })),
      volume: bagToList(payments.reduce((bag, p) => (p.originalAmount ? bag.add(fromJSON(p.originalAmount)) : bag), new MoneyBag())),
    },
    exposure: { categories, trace: exposure.trace.slice(0, 40) },
    lifecycle: lifecycleRail(payments),
    findings: {
      open: openFindings.length,
      bySeverity: severity,
      byRule: RULES.map((r) => ({ ruleId: r.id, title: r.name, open: openFindings.filter((f) => f.ruleId === r.id).length })).filter((r) => r.open > 0),
    },
    incidents: incidents
      .slice()
      .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || (a.onsetAt < b.onsetAt ? 1 : -1))
      .map((i) => ({
        id: i.id,
        title: i.title,
        severity: i.severity,
        status: i.status,
        payments: i.paymentIds.length,
        onsetAt: i.onsetAt,
        leadingHypothesis: ((l) => (l ? { title: l.title, strength: l.strength, status: l.status, decidedBy: l.decidedBy } : undefined))(leadingHypothesis(i.hypotheses)),
        exposure: i.exposure.lines.filter((l) => l.category !== "potential_duplicate").map((l) => ({ category: l.category, amount: l.amount, currency: l.currency })),
      })),
    providers: reliability(payments, (p) => p.provider),
    corridors: reliability(payments, (p) => p.corridor),
    series: [...hours.values()].sort((a, b) => (a.hour < b.hour ? -1 : 1)),
    freshness: {
      latestEventIngestedAt: latestIngest,
      latestEventOccurredAt: latestOccurred,
      lastRebuild: rebuild,
      lastReconciliationRun: run ? { id: run.id, completedAt: run.completedAt, findings: run.findingsCount } : undefined,
      sources: sources.map((s) => {
        const last = jobs.find((j) => j.sourceId === s.id);
        return { id: s.id, name: s.name, kind: s.kind, connection: s.connection, demo: s.demo, lastImportAt: last?.completedAt, lastImported: last?.imported };
      }),
    },
    recentActivity: auditLog.map((a) => ({ at: a.at, actor: a.actor, action: a.action, targetType: a.targetType, targetId: a.targetId })),
  };
}

async function maskSummary(ctx: ServiceContext, s: PaymentSummary): Promise<PaymentSummary> {
  const settings = await getSettings(ctx);
  return settings.maskCustomerData ? { ...s, walletAddress: maskWallet(s.walletAddress) } : s;
}

export async function searchPayments(ctx: ServiceContext, q: PaymentQuery) {
  const page = await ctx.repo.queryPayments(ctx.workspaceId, q);
  return { ...page, items: await Promise.all(page.items.map((s) => maskSummary(ctx, s))) };
}

/** Everything known about one payment, each element pointing to its source records. */
export async function paymentDetail(ctx: ServiceContext, id: string) {
  const ws = ctx.workspaceId;
  const p = await ctx.repo.getPayment(ws, id);
  if (!p) throw new ServiceError("not_found", `No payment ${id} in this workspace`);
  const [canonical, findings, incidents, links, settings, role, ledgerAll, changes] = await Promise.all([
    ctx.repo.getCanonicalEvents(
      ws,
      p.events.map((e) => e.eventId),
    ),
    ctx.repo.queryFindings(ws, { paymentId: id, limit: 100 }),
    ctx.repo.listIncidents(ws),
    ctx.repo.listLinks(ws, { targetId: id }),
    getSettings(ctx),
    roleOf(ctx),
    ctx.repo.listLedgerEntries(ws),
    ctx.repo.listChanges(ws),
  ]);
  const refs = new Set([...p.refs.paymentIds, ...p.refs.ledgerRefs, p.id]);
  const ledger = ledgerAll.filter((l) => refs.has(l.paymentRef)).sort((a, b) => (a.postedAt < b.postedAt ? -1 : 1));
  const raws = await ctx.repo.getRawEvents(
    ws,
    canonical.map((c) => c.rawEventId),
  );
  const rawById = new Map(raws.map((r) => [r.id, r]));
  const byId = new Map(canonical.map((c) => [c.id, c]));
  const ledgerBag = new MoneyBag();
  for (const l of ledger) ledgerBag.add(fromJSON(l.amount));
  const memberOf = incidents.filter((i) => i.paymentIds.includes(id));
  return {
    payment: { ...p, walletAddress: settings.maskCustomerData ? maskWallet(p.walletAddress) : p.walletAddress },
    timeline: p.events.map((e) => {
      const c = byId.get(e.eventId);
      const raw = rawById.get(e.rawEventId);
      return {
        ...e,
        description: untrusted(c?.description),
        errorMessage: untrusted(c?.errorMessage),
        attributes: c?.attributes,
        raw: raw ? { id: raw.id, format: raw.format, sha256: raw.sha256, receivedAt: raw.receivedAt, importJobId: raw.importJobId, payload: role === "admin" ? raw.payload : undefined } : undefined,
      };
    }),
    ledger: ledger.map((l) => ({ ...l, display: format(fromJSON(l.amount)) })),
    findings: findings.items,
    incidents: memberOf.map((i) => ({ id: i.id, title: i.title, severity: i.severity, status: i.status })),
    links,
    graph: paymentGraph(id, { payments: [p], findings: findings.items, ledger, changes, incidents: memberOf, links }),
    rawPayloadVisible: role === "admin",
  };
}

export async function listFindings(ctx: ServiceContext, q: FindingQuery) {
  const [page, run] = await Promise.all([ctx.repo.queryFindings(ctx.workspaceId, q), ctx.repo.latestRun(ctx.workspaceId)]);
  return { ...page, run, rules: RULES.map((r) => ({ id: r.id, title: r.name, description: r.description, determinism: r.determinism })) };
}

export async function listIncidents(ctx: ServiceContext) {
  const incidents = await ctx.repo.listIncidents(ctx.workspaceId);
  return incidents
    .slice()
    .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || (a.onsetAt < b.onsetAt ? 1 : -1))
    .map(({ hypotheses, exposure, ...rest }) => ({ ...rest, hypothesisCount: hypotheses.length, leadingHypothesis: hypotheses[0], exposure }));
}

export async function incidentDetail(ctx: ServiceContext, id: string) {
  const ws = ctx.workspaceId;
  const inc = await ctx.repo.getIncident(ws, id);
  if (!inc) throw new ServiceError("not_found", `No incident ${id} in this workspace`);
  const [payments, changes, links, decisions] = await Promise.all([
    ctx.repo.getPayments(ws, inc.paymentIds),
    ctx.repo.listChanges(ws),
    ctx.repo.listLinks(ws, { targetId: id }),
    ctx.repo.listDecisions(ws),
  ]);
  const related = new Set(inc.hypotheses.flatMap((h) => h.relatedChangeIds));
  return {
    incident: inc,
    payments: payments.map((p) => ({
      id: p.id,
      state: p.state,
      provider: p.provider,
      corridor: p.corridor,
      amount: p.originalAmount,
      lastEventAt: p.lastEventAt,
      webhookProcessor: p.attributes.webhookProcessor,
    })),
    changes: changes.filter((c) => related.has(c.id)).sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : 1)),
    links,
    decisions: decisions.filter((d) => d.targetId === id || inc.hypotheses.some((h) => h.id === d.targetId)),
    graph: incidentGraph(id, { payments, findings: [], ledger: [], changes, incidents: [inc], links }),
  };
}

export async function graphFor(ctx: ServiceContext, kind: "payment" | "incident", id: string) {
  if (kind === "payment") return (await paymentDetail(ctx, id)).graph;
  return (await incidentDetail(ctx, id)).graph;
}

export async function auditTrail(ctx: ServiceContext, limit = 200) {
  return ctx.repo.listAudit(ctx.workspaceId, Math.min(1000, Math.max(1, limit)));
}

export async function importHistory(ctx: ServiceContext) {
  const [jobs, sources] = await Promise.all([ctx.repo.listImportJobs(ctx.workspaceId, 50), ctx.repo.listSources(ctx.workspaceId)]);
  return { jobs, sources };
}
