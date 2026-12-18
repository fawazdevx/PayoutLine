import { useState } from "react";
import { call } from "../api";
import { JiraActions } from "../components/JiraActions";
import { Badge, Empty, ErrorState, Loading, Panel, SeverityBadge, StateBadge, Tabs } from "../components/ui";
import { dateTime, label, money, time } from "../format";
import { go } from "../router";
import type { IncidentDetail, IncidentList, OperationalContext, RootCauseHypothesis } from "../types";
import { useApi } from "../useApi";
import { GraphCanvas } from "./GraphView";

export function IncidentsView() {
  const list = useApi<IncidentList>("listIncidents");
  if (list.loading && !list.data) return <Loading what="Loading incidents" />;
  if (list.error) return <ErrorState error={list.error} retry={list.reload} />;
  return (
    <>
      <h1>Incidents</h1>
      <p className="muted small">
        Cohorts of problem payments that share a failure signature and over-represented attributes. Grouping is statistical; every cause below is a hypothesis until a person confirms it.
      </p>
      {!list.data?.length ? (
        <Panel>
          <Empty title="No incident cohorts">No group of problem payments is concentrated enough to call an incident.</Empty>
        </Panel>
      ) : (
        <div className="stack">
          {list.data.map((i) => (
            <a key={i.id} className="metric" href={`#/incidents/${encodeURIComponent(i.id)}`}>
              <div className="row">
                <SeverityBadge severity={i.severity} />
                <Badge>{i.status}</Badge>
                {i.demo && <Badge tone="demo">demo</Badge>}
                <strong style={{ color: "var(--text)" }}>{i.title}</strong>
              </div>
              <div className="muted small">
                {i.paymentIds.length} payments · onset {dateTime(i.onsetAt)} · {i.hypothesisCount} hypotheses · exposure{" "}
                {i.exposure.lines
                  .filter((l) => l.category !== "potential_duplicate")
                  .map((l) => money(l))
                  .join(" · ")}
              </div>
              {i.leadingHypothesis && (
                <div className="small">
                  Leading: {i.leadingHypothesis.title} <Badge tone={i.leadingHypothesis.strength === "strong" ? "accent" : "neutral"}>{i.leadingHypothesis.strength}</Badge>{" "}
                  <span className="faint">{i.leadingHypothesis.status === "hypothesis" ? "not confirmed" : i.leadingHypothesis.status}</span>
                </div>
              )}
            </a>
          ))}
        </div>
      )}
    </>
  );
}

type Tab = "analysis" | "payments" | "context" | "graph";

export function IncidentDetailView({ id }: { id: string }) {
  const d = useApi<IncidentDetail>("incidentDetail", { id }, [id]);
  const [tab, setTab] = useState<Tab>("analysis");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error>();
  if (d.loading && !d.data) return <Loading what="Loading incident" />;
  if (d.error) return <ErrorState error={d.error} retry={d.reload} />;
  const x = d.data;
  if (!x) return null;
  const inc = x.incident;

  const setStatus = async (status: string) => {
    setBusy(true);
    setErr(undefined);
    try {
      await call("setIncidentStatus", { id: inc.id, status });
      d.reload();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="row">
        <a href="#/incidents" className="muted">
          Incidents
        </a>
        <span className="faint">/</span>
        <SeverityBadge severity={inc.severity} />
        {inc.demo && <Badge tone="demo">demo</Badge>}
      </div>
      <h1>{inc.title}</h1>
      <Panel>
        <p>{inc.description}</p>
        <div className="row" style={{ marginTop: 10 }}>
          <span className="muted small">Status</span>
          {(["open", "investigating", "mitigated", "resolved"] as const).map((s) => (
            <button type="button" key={s} className={`btn btn-sm ${inc.status === s ? "btn-primary" : ""}`} disabled={busy || inc.status === s} onClick={() => setStatus(s)}>
              {s}
            </button>
          ))}
          <span style={{ flex: 1 }} />
          <a className="btn btn-sm" href={`#/payments?incident=${encodeURIComponent(inc.id)}`}>
            Open {inc.paymentIds.length} payments
          </a>
        </div>
        {err && <ErrorState error={err} />}
      </Panel>

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          ["analysis", "Analysis"],
          ["payments", `Payments (${inc.paymentIds.length})`],
          ["context", "Operational context"],
          ["graph", "Graph"],
        ]}
      />

      {tab === "analysis" && (
        <>
          <div className="grid grid-3">
            <Panel title="Exposure" className="">
              <table>
                <tbody>
                  {inc.exposure.lines.map((l) => (
                    <tr key={l.category + l.currency}>
                      <td>
                        {label(l.category)}
                        <div className="faint small">{l.count} payments</div>
                      </td>
                      <td className="num">{money(l)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="faint small">Per currency; never summed across currencies.</p>
            </Panel>
            <Panel title="Shared attributes" className="span-2">
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Attribute</th>
                      <th>Value</th>
                      <th className="num">In cohort</th>
                      <th className="num">In baseline</th>
                      <th className="num">Lift</th>
                      <th className="num">z</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inc.sharedAttributes.map((s) => {
                      const suspected = inc.suspected.some((v) => v.attribute === s.attribute && v.value === s.value);
                      return (
                        <tr key={s.attribute + s.value}>
                          <td>
                            {label(s.attribute)} {suspected && <Badge tone="accent">distinguishing</Badge>}
                          </td>
                          <td className="mono small">
                            {s.attribute === "timeWindow"
                              ? s.value
                                  .split("/")
                                  .map((t) => time(t))
                                  .join(" – ")
                              : s.value}
                          </td>
                          <td className="num">
                            {s.support}/{s.problemTotal}
                          </td>
                          <td className="num">
                            {s.baselineWithValue}/{s.baselineTotal}
                          </td>
                          <td className="num">{s.lift}</td>
                          <td className="num">{s.zScore}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {inc.differingAttributes.length > 0 && (
                <p className="small muted" style={{ marginTop: 8 }}>
                  Varies within the cohort:{" "}
                  {inc.differingAttributes
                    .map(
                      (d) =>
                        `${label(d.attribute)} (${Object.entries(d.values)
                          .map(([k, n]) => `${k} ${n}`)
                          .join(", ")})`,
                    )
                    .join("; ")}
                </p>
              )}
              <p className="faint small">{inc.method}</p>
            </Panel>
          </div>
          <Panel title="Root-cause hypotheses" actions={<span className="faint small">ranked by evidence tally, not probability</span>}>
            <div className="stack">
              {inc.hypotheses.map((h, i) => (
                <Hypothesis key={h.id} h={h} incidentId={inc.id} rank={i + 1} onChange={d.reload} />
              ))}
            </div>
          </Panel>
          <Panel title="Recommended next steps">
            <ol>
              {inc.nextSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </Panel>
        </>
      )}

      {tab === "payments" && (
        <Panel>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Payment</th>
                  <th>State</th>
                  <th className="num">Amount</th>
                  <th>Corridor</th>
                  <th>Processor</th>
                  <th>Last event</th>
                </tr>
              </thead>
              <tbody>
                {x.payments.map((p) => (
                  <tr key={p.id} className="clickable" onClick={() => go(`payments/${encodeURIComponent(p.id)}`)}>
                    <td className="mono">{p.id}</td>
                    <td>
                      <StateBadge state={p.state} />
                    </td>
                    <td className="num">{money(p.amount)}</td>
                    <td>{p.corridor}</td>
                    <td className="mono small">{p.webhookProcessor}</td>
                    <td className="mono small">{dateTime(p.lastEventAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {tab === "context" && <OpsContext incidentId={inc.id} changes={x.changes} links={x.links} onChange={d.reload} />}
      {tab === "graph" && <GraphCanvas graph={x.graph} height={600} />}
    </>
  );
}

function Hypothesis({ h, incidentId, rank, onChange }: { h: RootCauseHypothesis; incidentId: string; rank: number; onChange: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error>();
  const decide = async (status: string) => {
    setBusy(true);
    setErr(undefined);
    try {
      await call("decideHypothesis", { incidentId, hypothesisId: h.id, status, note: note || undefined });
      onChange();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="hyp">
      <div className="hyp-head">
        <span className="faint">#{rank}</span>
        <strong>{h.title}</strong>
        <Badge tone={h.strength === "strong" ? "accent" : h.strength === "moderate" ? "info" : "neutral"}>{h.strength}</Badge>
        <Badge tone={h.status === "confirmed" ? "good" : h.status === "rejected" ? "bad" : "neutral"}>{h.status === "hypothesis" ? "not confirmed" : h.status}</Badge>
        <span style={{ flex: 1 }} />
        <span className="hyp-score">score {h.score}/100</span>
      </div>
      <div className="bar" aria-hidden>
        <span style={{ width: `${Math.max(0, Math.min(100, h.score))}%` }} />
      </div>
      <div className="small faint">{h.scoreBreakdown.map((b) => `${b.factor} ${b.points > 0 ? "+" : ""}${b.points}`).join(" · ")}</div>
      <div className="grid grid-2">
        <div>
          <h3>Supporting</h3>
          <ul className="obs supp small">
            {h.supporting.map((o) => (
              <li key={o.text}>
                {o.text} {o.kind === "interpretation" && <Badge tone="warn">interpretation</Badge>}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3>Contradicting</h3>
          {h.contradicting.length === 0 ? (
            <p className="small faint">None observed.</p>
          ) : (
            <ul className="obs contra small">
              {h.contradicting.map((o) => (
                <li key={o.text}>{o.text}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {h.missingEvidence.length > 0 && (
        <div className="small">
          <h3>Would confirm or refute</h3>
          <ul className="obs small">
            {h.missingEvidence.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {h.decidedBy && (
        <p className="small muted">
          {h.status} by {h.decidedBy} at {dateTime(h.decidedAt)}
        </p>
      )}
      <div className="row">
        <input placeholder="Evidence note (required to confirm)" value={note} onChange={(e) => setNote(e.target.value)} style={{ flex: 1 }} aria-label="Decision note" />
        <button type="button" className="btn btn-sm" disabled={busy || !note.trim() || h.status === "confirmed"} onClick={() => decide("confirmed")}>
          Confirm
        </button>
        <button type="button" className="btn btn-sm btn-danger" disabled={busy || h.status === "rejected"} onClick={() => decide("rejected")}>
          Reject
        </button>
        {h.status !== "hypothesis" && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => decide("hypothesis")}>
            Reset
          </button>
        )}
      </div>
      {err && <ErrorState error={err} />}
    </div>
  );
}

function OpsContext({ incidentId, changes, links, onChange }: { incidentId: string; changes: IncidentDetail["changes"]; links: IncidentDetail["links"]; onChange: () => void }) {
  const oc = useApi<OperationalContext>("operationalContext", { id: incidentId }, [incidentId, links.length]);
  return (
    <div className="grid grid-2">
      <Panel title="Engineering changes considered">
        {changes.length === 0 ? (
          <Empty title="No candidate changes">No imported deployment, PR, commit or build falls in the lookback window.</Empty>
        ) : (
          <table>
            <tbody>
              {changes.map((c) => (
                <tr key={c.id}>
                  <td className="mono small">{dateTime(c.occurredAt)}</td>
                  <td>
                    <Badge>{c.kind.replace("_", " ")}</Badge> {c.title}
                    <div className="faint small">
                      {c.service}
                      {c.version ? `@${c.version}` : ""} · {c.author ?? "unknown author"} · {c.origin === "demo" ? "demo record" : c.origin}
                      {c.jiraKey ? ` · ${c.jiraKey}` : ""}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      <Panel title="Jira">
        <JiraActions targetType="incident" targetId={incidentId} links={links} onChange={onChange} />
      </Panel>
      <Panel title="Linked issues and development artifacts (Teamwork Graph)">
        {oc.loading && !oc.data ? (
          <Loading what="Asking Jira and Teamwork Graph" />
        ) : oc.error ? (
          <ErrorState error={oc.error} retry={oc.reload} />
        ) : (
          <div className="stack">
            {oc.data?.demoKeys.map((k) => (
              <div key={k.key} className="callout">
                <Badge tone="demo">{k.key}</Badge> {k.note}
              </div>
            ))}
            {oc.data?.issues.length === 0 && <p className="muted small">No real Jira issue is linked yet. Link one to see its PRs, commits, builds and deployments.</p>}
            {oc.data?.issues.map((i) => (
              <div key={i.key} className="hyp">
                <div className="hyp-head">
                  <strong>{i.key}</strong>
                  {i.issue.status === "ok" ? (
                    <span>
                      {i.issue.data.summary} <Badge>{i.issue.data.status}</Badge>
                    </span>
                  ) : (
                    <Source r={i.issue} />
                  )}
                </div>
                {i.artifacts.status === "ok" ? (
                  <ul className="small">
                    {i.artifacts.data.map((a) => (
                      <li key={a.id}>
                        <Badge>{a.type.replace("_", " ")}</Badge> {a.url ? <a href={a.url}>{a.title}</a> : a.title} {a.state && <span className="faint">{a.state}</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Source r={i.artifacts} />
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>
      <Panel title="Runbooks (Confluence)">
        {oc.data && (
          <>
            <p className="faint small">Searched for “{oc.data.runbookQuery}”.</p>
            {oc.data.runbooks.status === "ok" ? (
              <ul>
                {oc.data.runbooks.data.map((r) => (
                  <li key={r.id}>
                    <a href={r.url} target="_blank" rel="noreferrer">
                      {r.title}
                    </a>{" "}
                    <span className="faint small">{r.space}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Source r={oc.data.runbooks} />
            )}
          </>
        )}
      </Panel>
    </div>
  );
}

function Source({ r }: { r: { status: string; reason?: string } }) {
  return (
    <div className="small">
      <Badge tone={r.status === "unauthorized" ? "bad" : "neutral"}>{r.status.replace(/_/g, " ")}</Badge> <span className="muted">{r.reason}</span>
    </div>
  );
}
