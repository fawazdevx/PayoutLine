import { randomId } from "../domain/ids";
import { format, fromJSON } from "../domain/money";
import { type InvestigationReport, type ReportSection, type ReportStatement, type ReportType, STAGE_LABEL } from "../domain/types";
import { EXPOSURE_LABEL } from "../engine/exposure";
import { hypothesisStatusText } from "../engine/incidents/hypotheses";
import { toCsv } from "../security/csv";
import { allFindings, audit, requireRole, type ServiceContext, ServiceError } from "./context";
import { commandCenter, incidentDetail, paymentDetail } from "./queries";

const fact = (text: string, sources: string[]): ReportStatement => ({ text, kind: "fact", sources });
const calc = (text: string, sources: string[]): ReportStatement => ({ text, kind: "calculation", sources });
const interp = (text: string, sources: string[] = []): ReportStatement => ({ text, kind: "interpretation", sources });

async function paymentReport(ctx: ServiceContext, id: string): Promise<Omit<InvestigationReport, "id" | "workspaceId" | "generatedAt" | "generatedBy">> {
  const d = await paymentDetail(ctx, id);
  const p = d.payment;
  const sections: ReportSection[] = [
    {
      heading: "Status",
      statements: [
        fact(`Payment ${p.id} is ${p.state.replace(/_/g, " ")}: ${p.stateReason}`, p.lastVerifiedEvent ? [p.lastVerifiedEvent.eventId] : []),
        ...(p.originalAmount
          ? [
              fact(
                `Original amount ${format(fromJSON(p.originalAmount))}.`,
                p.events.filter((e) => e.stage === "funding").map((e) => e.eventId),
              ),
            ]
          : []),
        calc(
          `${p.completeness.present} of ${p.completeness.expected} expected stages have events${p.completeness.missingStages.length ? `; missing: ${p.completeness.missingStages.map((s) => STAGE_LABEL[s]).join(", ")}` : ""}.`,
          [],
        ),
      ],
    },
    {
      heading: "Timeline",
      statements: [],
      table: {
        columns: ["Occurred", "Received", "Stage", "Status", "Amount", "Source", "Event"],
        rows: d.timeline.map((e) => [
          e.occurredAt,
          e.ingestedAt,
          STAGE_LABEL[e.stage],
          `${e.status}${e.duplicateOf ? " (duplicate)" : ""}`,
          e.amount ? format(fromJSON(e.amount)) : "",
          e.source,
          e.sourceEventId,
        ]),
      },
    },
    {
      heading: "Reconciliation findings",
      statements: d.findings.length
        ? d.findings.map((f) => fact(`${f.severity.toUpperCase()} ${f.title}: expected ${f.expected}; observed ${f.observed}.`, [f.id, ...f.sourceRecordIds]))
        : [calc("All 14 reconciliation rules ran; none produced a finding.", [])],
    },
  ];
  if (d.incidents.length)
    sections.push({ heading: "Incidents", statements: d.incidents.map((i) => interp(`Grouped into incident "${i.title}" by cohort analysis (statistical, not proof of cause).`, [i.id])) });
  if (p.flags.length) sections.push({ heading: "Data-quality flags", statements: p.flags.map((f) => fact(f.message, f.eventIds)) });
  return { type: "payment", title: `Payment investigation — ${p.id}`, scope: p.id, sections, demo: p.demo };
}

async function incidentReport(ctx: ServiceContext, id: string) {
  const d = await incidentDetail(ctx, id);
  const inc = d.incident;
  const sections: ReportSection[] = [
    {
      heading: "Summary",
      statements: [
        calc(`${inc.paymentIds.length} payments share the failure signature "${inc.failureSignature}" from ${inc.onsetAt}.`, inc.paymentIds.slice(0, 50)),
        fact(`Status: ${inc.status}. Severity: ${inc.severity}.`, [inc.id]),
        interp(inc.method),
      ],
    },
    {
      heading: "Shared attributes",
      statements: [],
      table: {
        columns: ["Attribute", "Value", "In cohort", "In baseline", "Lift", "z"],
        rows: inc.sharedAttributes.map((s) => [s.attribute, s.value, `${s.support}/${s.problemTotal}`, `${s.baselineWithValue}/${s.baselineTotal}`, s.lift, s.zScore]),
      },
    },
    {
      heading: "Exposure (per currency; never summed across currencies)",
      statements: inc.exposure.lines.map((l) => calc(`${EXPOSURE_LABEL[l.category]}: ${format(fromJSON(l))} across ${l.count} payments.`, l.paymentIds.slice(0, 50))),
    },
    {
      heading: "Hypotheses (not conclusions)",
      statements: inc.hypotheses.flatMap((h) => [
        interp(
          `${h.status === "hypothesis" ? "Hypothesis" : h.status === "confirmed" ? `Confirmed by ${h.decidedBy}` : `Rejected by ${h.decidedBy}`} — ${h.title} (${h.strength}, score ${h.score}: ${h.scoreBreakdown.map((b) => `${b.factor} ${b.points > 0 ? "+" : ""}${b.points}`).join(", ")}).`,
          [h.id],
        ),
        ...h.supporting.map((o) => observation("Supports", o, inc.id)),
        ...h.contradicting.map((o) => observation("Contradicts", o, inc.id)),
        ...h.missingEvidence.map((m) => interp(`Would confirm or refute: ${m}`)),
      ]),
    },
    { heading: "Recommended next steps", statements: inc.nextSteps.map((s) => interp(s)) },
  ];
  if (d.changes.length)
    sections.push({
      heading: "Engineering changes considered",
      statements: [],
      table: {
        columns: ["When", "Kind", "Service", "Version", "Title", "Jira", "Origin"],
        rows: d.changes.map((c) => [c.occurredAt, c.kind, c.service, c.version ?? "", c.title, c.jiraKey ?? "", c.origin]),
      },
    });
  return { type: "incident" as const, title: `Incident report — ${inc.title}`, scope: inc.id, sections, demo: inc.demo };
}

async function reconciliationReport(ctx: ServiceContext) {
  const [all, run] = await Promise.all([allFindings(ctx), ctx.repo.latestRun(ctx.workspaceId)]);
  if (!run) throw new ServiceError("not_found", "No reconciliation run yet. Import data first.");
  const f = all;
  return {
    type: "reconciliation" as const,
    title: `Reconciliation report — run ${run.id}`,
    scope: run.id,
    demo: f.some((x) => x.demo),
    sections: [
      {
        heading: "Run",
        statements: [
          fact(
            `Run ${run.id} evaluated ${run.paymentsEvaluated} payments as of ${run.asOf} (input digest ${run.inputDigest}; FX tolerance ${run.config.fxToleranceBps} bps, stale after ${run.config.staleAfterMinutes} min).`,
            [run.id],
          ),
          calc(`${f.length} findings; ${f.filter((x) => x.status === "open").length} open.`, []),
        ],
      },
      {
        heading: "Findings",
        statements: [],
        table: {
          columns: ["Severity", "Rule", "Payment", "Expected", "Observed", "Difference", "Status", "Determinism"],
          rows: f.map((x) => [x.severity, x.ruleId, x.paymentId, x.expected, x.observed, x.difference ?? "", x.status, x.determinism]),
        },
      },
    ],
  };
}

async function providerReport(ctx: ServiceContext, provider?: string) {
  const cc = await commandCenter(ctx);
  const rows = cc.providers.filter((p) => !provider || p.name === provider);
  if (provider && !rows.length) throw new ServiceError("not_found", `No payments for provider ${provider}`);
  return {
    type: "provider" as const,
    title: provider ? `Provider report — ${provider}` : "Provider performance report",
    scope: provider ?? "all providers",
    demo: cc.demo,
    sections: [
      { heading: "Method", statements: [interp("Completion rate counts completed payments over payments no longer in flight. Median completion time is first to last event of completed payments.")] },
      {
        heading: "Providers",
        statements: [],
        table: {
          columns: ["Provider", "Payments", "Completed", "Problems", "Completion", "Median seconds"],
          rows: rows.map((r) => [
            r.name,
            String(r.total),
            String(r.byState.completed),
            String(r.problems),
            `${r.completionRate}${r.completionPct ? ` (${r.completionPct}%)` : ""}`,
            r.medianCompletionSeconds === undefined ? "" : String(r.medianCompletionSeconds),
          ]),
        },
      },
    ],
  };
}

async function exposureReport(ctx: ServiceContext) {
  const cc = await commandCenter(ctx);
  return {
    type: "exposure" as const,
    title: "Financial exposure report",
    scope: `as of ${cc.asOf}`,
    demo: cc.demo,
    sections: [
      {
        heading: "Method",
        statements: [
          interp(
            "Each payment counts once, in one principal category. Potential duplicates are reported separately and never added to principal exposure. Amounts are per currency and never summed across currencies.",
          ),
        ],
      },
      {
        heading: "By category",
        statements: cc.exposure.categories.filter((c) => c.count).map((c) => calc(`${c.label}: ${c.amounts.map((a) => format(fromJSON(a))).join(" · ")} (${c.count} payments).`, [])),
      },
      { heading: "Calculation trace", statements: cc.exposure.trace.map((t) => calc(t, [])) },
    ],
  };
}

async function operationsReport(ctx: ServiceContext) {
  const cc = await commandCenter(ctx);
  return {
    type: "operations" as const,
    title: "Operations summary",
    scope: `as of ${cc.asOf}`,
    demo: cc.demo,
    sections: [
      {
        heading: "Payments",
        statements: cc.totals.byState.filter((s) => s.count).map((s) => calc(`${s.count} ${s.state.replace(/_/g, " ")}: ${s.amounts.map((a) => format(fromJSON(a))).join(" · ")}.`, [])),
      },
      {
        heading: "Incidents",
        statements: cc.incidents.length
          ? cc.incidents.map((i) =>
              interp(
                `${i.severity.toUpperCase()} ${i.title} — ${i.status}; leading hypothesis: ${i.leadingHypothesis ? `${i.leadingHypothesis.title} (${i.leadingHypothesis.strength}, ${hypothesisStatusText(i.leadingHypothesis)})` : "none"}.`,
                [i.id],
              ),
            )
          : [calc("No incident cohorts detected.", [])],
      },
      {
        heading: "Reconciliation",
        statements: [
          calc(
            `${cc.findings.open} open findings: ${
              Object.entries(cc.findings.bySeverity)
                .filter(([, n]) => n)
                .map(([s, n]) => `${n} ${s}`)
                .join(", ") || "none"
            }.`,
            [],
          ),
        ],
      },
      {
        heading: "Data freshness",
        statements: [calc(`Latest event received ${cc.freshness.latestEventIngestedAt ?? "never"}; analysis clock ${cc.asOf}${cc.demoClock ? " (pinned demo clock)" : ""}.`, [])],
      },
    ],
  };
}

/** A hypothesis observation in a report. One citing records is a fact; a statistic computed over the cohort cites the incident and is a calculation; a judgement stays an interpretation. */
function observation(label: string, o: { kind: "fact" | "interpretation"; text: string; recordIds: string[] }, incidentId: string) {
  if (o.kind === "interpretation") return interp(`${label}: ${o.text}`, o.recordIds);
  return o.recordIds.length ? fact(`${label}: ${o.text}`, o.recordIds) : calc(`${label}: ${o.text}`, [incidentId]);
}

export async function generateReport(ctx: ServiceContext, type: ReportType, scope?: string): Promise<InvestigationReport> {
  await requireRole(ctx, "viewer");
  const need = (s?: string) => {
    if (!s) throw new ServiceError("invalid", `A ${type} report needs a scope id`);
    return s;
  };
  const body =
    type === "payment"
      ? await paymentReport(ctx, need(scope))
      : type === "incident"
        ? await incidentReport(ctx, need(scope))
        : type === "reconciliation"
          ? await reconciliationReport(ctx)
          : type === "provider"
            ? await providerReport(ctx, scope)
            : type === "exposure"
              ? await exposureReport(ctx)
              : await operationsReport(ctx);
  const report: InvestigationReport = { ...body, id: randomId("rpt"), workspaceId: ctx.workspaceId, generatedAt: ctx.now(), generatedBy: ctx.accountId };
  await ctx.repo.saveReport(report);
  await audit(ctx, "report.generated", "report", report.id, { type, scope: body.scope });
  return report;
}

const TAG: Record<ReportStatement["kind"], string> = { fact: "FACT", calculation: "CALC", interpretation: "INTERPRETATION" };

export function reportToMarkdown(r: InvestigationReport): string {
  const out = [`# ${r.title}`, "", `${r.demo ? "> **DEMO DATA** — synthetic records, not real payments.\n\n" : ""}Generated ${r.generatedAt} · scope ${r.scope} · report ${r.id}`, ""];
  out.push(
    "Every statement is tagged: FACT (read from a source record), CALC (computed from source records), INTERPRETATION (a judgement; verify before acting). Bracketed ids are the source records.",
    "",
  );
  for (const s of r.sections) {
    out.push(`## ${s.heading}`, "");
    for (const st of s.statements)
      out.push(`- **${TAG[st.kind]}** ${st.text}${st.sources.length ? ` [${st.sources.slice(0, 6).join(", ")}${st.sources.length > 6 ? `, +${st.sources.length - 6}` : ""}]` : ""}`);
    if (s.table) {
      const esc = (c: string) => c.replace(/\|/g, "\\|").replace(/\n/g, " ");
      out.push("", `| ${s.table.columns.join(" | ")} |`, `| ${s.table.columns.map(() => "---").join(" | ")} |`, ...s.table.rows.map((row) => `| ${row.map(esc).join(" | ")} |`));
    }
    out.push("");
  }
  return out.join("\n");
}

/** Flat CSV of every statement and table row; formula-safe. */
export function reportToCsv(r: InvestigationReport): string {
  const rows: unknown[][] = [];
  for (const s of r.sections) {
    for (const st of s.statements) rows.push([s.heading, TAG[st.kind], st.text, st.sources.join(" ")]);
    if (s.table) for (const row of s.table.rows) rows.push([s.heading, "ROW", s.table.columns.map((c, i) => `${c}: ${row[i] ?? ""}`).join("; "), ""]);
  }
  return toCsv(["section", "kind", "text", "sources"], rows);
}

export async function getReport(ctx: ServiceContext, id: string, as: "json" | "markdown" | "csv" = "json") {
  const r = await ctx.repo.getReport(ctx.workspaceId, id);
  if (!r) throw new ServiceError("not_found", `No report ${id}`);
  if (as === "markdown") return { report: r, content: reportToMarkdown(r), mime: "text/markdown" };
  if (as === "csv") return { report: r, content: reportToCsv(r), mime: "text/csv" };
  return { report: r };
}

export async function listReports(ctx: ServiceContext) {
  return (await ctx.repo.listReports(ctx.workspaceId, 50)).map(({ sections, ...r }) => ({ ...r, sectionCount: sections.length }));
}
