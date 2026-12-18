import { useState } from "react";
import { call } from "../api";
import { Badge, Empty, ErrorState, KindTag, Loading, Panel } from "../components/ui";
import { dateTime } from "../format";
import { go } from "../router";
import type { IncidentList, InvestigationReport, ReportList } from "../types";
import { useApi } from "../useApi";

const TYPES: Array<[string, string, string]> = [
  ["operations", "Operations summary", "Payments, incidents, findings and freshness right now."],
  ["exposure", "Financial exposure", "Per-currency exposure by category, with the calculation trace."],
  ["reconciliation", "Reconciliation", "The latest run with every finding."],
  ["provider", "Provider performance", "Completion rates and timings per provider."],
  ["incident", "Incident report", "Cohort statistics, exposure, hypotheses and next steps."],
  ["payment", "Payment investigation", "One payment's lifecycle, evidence and findings."],
];

function download(name: string, mime: string, content: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type: mime }));
  a.download = name;
  a.click();
}

export function ReportsView({ reportId }: { reportId?: string }) {
  const list = useApi<ReportList>("listReports", {}, [reportId]);
  const incidents = useApi<IncidentList>("listIncidents");
  const [scope, setScope] = useState("");
  const [busy, setBusy] = useState<string>();
  const [err, setErr] = useState<Error>();

  const generate = async (type: string) => {
    setBusy(type);
    setErr(undefined);
    try {
      const r = await call<InvestigationReport>("generateReport", { type, scope: scope || undefined });
      go(`reports/${r.id}`);
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(undefined);
    }
  };

  if (reportId) return <ReportDoc id={reportId} />;
  return (
    <>
      <h1>Reports</h1>
      <Panel title="Generate">
        <div className="filters" style={{ marginBottom: 12 }}>
          <label className="field" style={{ flex: 1 }}>
            Scope for incident, payment or provider reports
            <input value={scope} onChange={(e) => setScope(e.target.value)} placeholder="Incident id, payment id or provider name" list="scopes" />
            <datalist id="scopes">
              {incidents.data?.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.title}
                </option>
              ))}
            </datalist>
          </label>
        </div>
        <div className="grid grid-3">
          {TYPES.map(([t, l, help]) => (
            <button type="button" key={t} className="metric" disabled={!!busy} onClick={() => generate(t)}>
              <strong style={{ color: "var(--text)" }}>{busy === t ? "Generating…" : l}</strong>
              <span className="muted small">{help}</span>
            </button>
          ))}
        </div>
        {err && <ErrorState error={err} />}
      </Panel>
      <Panel title="Generated reports">
        {list.loading && !list.data ? (
          <Loading />
        ) : list.error ? (
          <ErrorState error={list.error} retry={list.reload} />
        ) : !list.data?.length ? (
          <Empty title="No reports yet" />
        ) : (
          <table>
            <tbody>
              {list.data.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => go(`reports/${r.id}`)}>
                  <td>
                    {r.title} {r.demo && <Badge tone="demo">demo</Badge>}
                  </td>
                  <td className="muted">{r.type}</td>
                  <td className="mono small">{dateTime(r.generatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}

function ReportDoc({ id }: { id: string }) {
  const r = useApi<{ report: InvestigationReport }>("getReport", { id }, [id]);
  if (r.loading && !r.data) return <Loading what="Loading report" />;
  if (r.error) return <ErrorState error={r.error} retry={r.reload} />;
  const rep = r.data?.report;
  if (!rep) return null;
  const exp = async (as: "markdown" | "csv") => {
    const x = await call<{ content: string; mime: string }>("getReport", { id, as });
    download(`${rep.id}.${as === "markdown" ? "md" : "csv"}`, x.mime, x.content);
  };
  return (
    <>
      <div className="row">
        <a href="#/reports" className="muted">
          Reports
        </a>
        <span className="faint">/</span>
        <h1>{rep.title}</h1>
        {rep.demo && <Badge tone="demo">demo data</Badge>}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-sm" onClick={() => exp("markdown")}>
          Markdown
        </button>
        <button type="button" className="btn btn-sm" onClick={() => exp("csv")}>
          CSV
        </button>
      </div>
      <Panel className="report">
        <p className="muted small">
          Generated {dateTime(rep.generatedAt)} by {rep.generatedBy} · scope {rep.scope}
        </p>
        <div className="row small" style={{ marginTop: 6 }}>
          <KindTag kind="fact" /> read from a source record <KindTag kind="calculation" /> computed from source records <KindTag kind="interpretation" /> a judgement to verify
        </div>
        {rep.sections.map((s) => (
          <section key={s.heading}>
            <h2>{s.heading}</h2>
            {s.statements.map((st, i) => (
              <div className="stmt" key={`${s.heading}-${i}`}>
                <KindTag kind={st.kind} />
                <span>{st.text}</span>
                {st.sources.length > 0 && (
                  <span className="src" title={st.sources.join(", ")}>
                    [{st.sources.slice(0, 3).join(", ")}
                    {st.sources.length > 3 ? ` +${st.sources.length - 3}` : ""}]
                  </span>
                )}
              </div>
            ))}
            {s.table && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {s.table.columns.map((c) => (
                        <th key={c}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {s.table.rows.map((row, i) => (
                      <tr key={`${s.heading}-r${i}`}>
                        {row.map((c, j) => (
                          <td key={`${i}-${j}`} className="small">
                            {c}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
      </Panel>
    </>
  );
}
