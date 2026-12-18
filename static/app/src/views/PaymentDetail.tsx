import { useState } from "react";
import { call } from "../api";
import { JiraActions } from "../components/JiraActions";
import { Badge, Empty, ErrorState, Kv, Loading, Panel, SeverityBadge, StateBadge, Tabs } from "../components/ui";
import { dateTime, label, money, time } from "../format";
import { go } from "../router";
import type { PaymentDetail } from "../types";
import { useApi } from "../useApi";
import { GraphCanvas } from "./GraphView";

type Tab = "overview" | "timeline" | "evidence" | "findings" | "graph" | "actions";

export function PaymentDetailView({ id }: { id: string }) {
  const d = useApi<PaymentDetail>("paymentDetail", { id }, [id]);
  const [tab, setTab] = useState<Tab>("overview");
  if (d.loading && !d.data) return <Loading what="Reconstructing payment" />;
  if (d.error) return <ErrorState error={d.error} retry={d.reload} />;
  const x = d.data;
  if (!x) return null;
  const p = x.payment;

  return (
    <>
      <div className="row">
        <a href="#/payments" className="muted">
          Payments
        </a>
        <span className="faint">/</span>
        <h1 className="mono">{p.id}</h1>
        <StateBadge state={p.state} />
        {p.demo && <Badge tone="demo">demo</Badge>}
      </div>
      <Panel>
        <p>{p.stateReason}</p>
        <Kv
          rows={[
            ["Original amount", money(p.originalAmount)],
            ["Current amount", money(p.currentAmount)],
            ["Credited", money(p.creditedAmount)],
            ["Provider", p.providers.length > 1 ? `${p.provider} (also ${p.providers.filter((v) => v !== p.provider).join(", ")})` : p.provider],
            ["Route", label(p.route)],
            ["Corridor", p.corridor],
            ["Network", p.network],
            ["Last verified event", p.lastVerifiedEvent ? `${label(p.lastVerifiedEvent.stage)} ${p.lastVerifiedEvent.status} at ${time(p.lastVerifiedEvent.occurredAt)}` : "—"],
            ["Stages with events", `${p.completeness.present} of ${p.completeness.expected}`],
          ]}
        />
      </Panel>

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          ["overview", "Lifecycle"],
          ["timeline", `Timeline (${x.timeline.length})`],
          ["evidence", "Evidence"],
          ["findings", `Findings (${x.findings.length})`],
          ["graph", "Graph"],
          ["actions", "Actions"],
        ]}
      />

      {tab === "overview" && (
        <Panel title="Legs">
          <div className="legs">
            {p.legs
              .filter((l) => l.expected || l.state !== "missing")
              .map((l) => (
                <div key={l.stage} className={`leg ${l.state === "missing" ? "missing" : `s-${l.state}`}`}>
                  <div className="leg-stage">{label(l.stage)}</div>
                  <div>{l.state === "missing" ? "no event" : l.state}</div>
                  {l.amount && <div className="small">{money(l.amount)}</div>}
                  {l.counterAmount && <div className="small muted">→ {money(l.counterAmount)}</div>}
                  {l.fxRate && <div className="faint small">rate {l.fxRate}</div>}
                  {l.attempts.length > 1 && <Badge tone="warn">{l.attempts.length} attempts</Badge>}
                </div>
              ))}
          </div>
          {p.flags.length > 0 && (
            <div className="stack" style={{ marginTop: 14 }}>
              <h3>Data-quality flags</h3>
              {p.flags.map((f) => (
                <div key={f.code + f.message} className="callout">
                  <Badge>{f.code.replace(/_/g, " ")}</Badge> {f.message}
                </div>
              ))}
            </div>
          )}
          {x.incidents.length > 0 && (
            <div className="stack" style={{ marginTop: 14 }}>
              <h3>Part of incident</h3>
              {x.incidents.map((i) => (
                <a key={i.id} href={`#/incidents/${encodeURIComponent(i.id)}`}>
                  <SeverityBadge severity={i.severity} /> {i.title}
                </a>
              ))}
            </div>
          )}
        </Panel>
      )}

      {tab === "timeline" && (
        <Panel title="Events in occurrence order" actions={<span className="faint small">occurred · received</span>}>
          <div className="timeline">
            {x.timeline.map((e) => {
              const late = e.arrivalIndex !== x.timeline.indexOf(e);
              return (
                <div key={e.eventId} className={`tl-row ${e.duplicateOf ? "dup" : ""} ${late ? "late" : ""}`}>
                  <span className="when">{time(e.occurredAt)}</span>
                  <span className="recv" title={late ? "Received out of order" : "Received"}>
                    {time(e.ingestedAt)}
                  </span>
                  <div className="stack" style={{ gap: 4 }}>
                    <div className="row" style={{ gap: 6 }}>
                      <strong>{label(e.stage)}</strong>
                      <Badge tone={e.status === "succeeded" ? "good" : e.status === "failed" || e.status === "reversed" ? "bad" : "warn"}>{e.status}</Badge>
                      {e.amount && <span>{money(e.amount)}</span>}
                      {e.attempt > 1 && <Badge>attempt {e.attempt}</Badge>}
                      {e.duplicateOf && <Badge tone="warn">duplicate delivery</Badge>}
                      {late && <Badge tone="warn">arrived out of order</Badge>}
                      {e.errorCode && <Badge tone="bad">{e.errorCode}</Badge>}
                    </div>
                    <div className="faint small mono">
                      {e.source} · {e.sourceEventId} · {e.provider}
                    </div>
                    {[e.description, e.errorMessage].filter(Boolean).map((u) => (
                      <div key={u?.untrustedText} className={`untrusted ${u?.containsInstructionLikeText ? "flag" : ""}`} title="Imported text, shown as data">
                        {u?.containsInstructionLikeText && <Badge tone="warn">contains instruction-like text (ignored)</Badge>} {u?.untrustedText}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>
      )}

      {tab === "evidence" && (
        <div className="grid grid-2">
          <Panel title="Source records">
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Raw record sha256</th>
                    <th>Import</th>
                  </tr>
                </thead>
                <tbody>
                  {x.timeline.map((e) => (
                    <tr key={e.eventId}>
                      <td className="small">
                        {label(e.stage)} {e.status}
                        <div className="faint mono">{e.sourceEventId}</div>
                      </td>
                      <td className="mono faint small">{e.raw?.sha256.slice(0, 16)}…</td>
                      <td className="mono faint small">{e.raw?.importJobId?.slice(0, 12)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!x.rawPayloadVisible && <p className="faint small">Raw payloads may hold customer data; workspace admins can view them.</p>}
            {x.rawPayloadVisible && (
              <details style={{ marginTop: 10 }}>
                <summary>Raw payloads (admin)</summary>
                {x.timeline.map((e) => (
                  <pre key={e.eventId} className="draft">
                    {e.raw?.payload}
                  </pre>
                ))}
              </details>
            )}
          </Panel>
          <Panel title="Ledger entries">
            {x.ledger.length === 0 ? (
              <Empty title="No ledger entries reference this payment">Ledger rules stay silent when no ledger data was imported.</Empty>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Posted</th>
                    <th>Account</th>
                    <th>Type</th>
                    <th className="num">Debit</th>
                    <th className="num">Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {x.ledger.map((l) => (
                    <tr key={l.id}>
                      <td className="mono small">{time(l.postedAt)}</td>
                      <td className="small">{l.account}</td>
                      <td className="small muted">{l.entryType}</td>
                      <td className="num">{l.direction === "debit" ? l.display : ""}</td>
                      <td className="num">{l.direction === "credit" ? l.display : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        </div>
      )}

      {tab === "findings" && (
        <Panel>
          {x.findings.length === 0 ? (
            <Empty title="No findings">All enabled reconciliation rules evaluated this payment and found nothing.</Empty>
          ) : (
            <div className="stack">
              {x.findings.map((f) => (
                <FindingCard key={f.id} f={f} onChange={d.reload} />
              ))}
            </div>
          )}
        </Panel>
      )}

      {tab === "graph" && <GraphCanvas graph={x.graph} height={560} />}

      {tab === "actions" && (
        <div className="grid grid-2">
          <Panel title="Jira">
            <JiraActions targetType="payment" targetId={p.id} links={x.links} onChange={d.reload} />
          </Panel>
          <Panel title="Report">
            <p className="muted small">An investigation report where every statement is tagged fact, calculation or interpretation, with its source records.</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                const r = await call<{ id: string }>("generateReport", { type: "payment", scope: p.id });
                go(`reports/${r.id}`);
              }}
            >
              Generate payment report
            </button>
            <p className="faint small" style={{ marginTop: 10 }}>
              Generated {dateTime(p.asOf)} analysis. PayoutLine never moves, reverses or refunds money.
            </p>
          </Panel>
        </div>
      )}
    </>
  );
}

export function FindingCard({ f, onChange }: { f: PaymentDetail["findings"][number]; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const set = async (status: string) => {
    setBusy(true);
    try {
      await call("setFindingStatus", { id: f.id, status });
      onChange();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="hyp">
      <div className="hyp-head">
        <SeverityBadge severity={f.severity} />
        <strong>{f.title}</strong>
        <Badge>{f.ruleId.replace(/_/g, " ")}</Badge>
        <Badge tone={f.determinism === "deterministic" ? "good" : "info"}>{f.determinism}</Badge>
        <span style={{ flex: 1 }} />
        <Badge tone={f.status === "open" ? "warn" : "neutral"}>{f.status}</Badge>
      </div>
      <Kv
        rows={[
          ["Expected", f.expected],
          ["Observed", f.observed],
          ["Difference", f.difference ?? (f.differenceAmount ? money(f.differenceAmount) : "—")],
        ]}
      />
      <p className="small">{f.explanation}</p>
      <details>
        <summary className="small muted">Procedure and {f.sourceRecordIds.length} source records</summary>
        <ol className="small">
          {f.procedure.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <div className="mono faint small">{f.sourceRecordIds.join(", ")}</div>
      </details>
      <div className="row">
        {f.status !== "acknowledged" && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => set("acknowledged")}>
            Acknowledge
          </button>
        )}
        {f.status !== "resolved" && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => set("resolved")}>
            Mark resolved
          </button>
        )}
        {f.status !== "open" && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => set("open")}>
            Reopen
          </button>
        )}
      </div>
    </div>
  );
}
