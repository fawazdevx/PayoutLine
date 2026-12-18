import { Fragment, useState } from "react";
import { call } from "../api";
import { Badge, Empty, ErrorState, Loading, Panel, SeverityBadge } from "../components/ui";
import { dateTime } from "../format";
import { go, setQuery, useRoute } from "../router";
import type { FindingsPage } from "../types";
import { useApi } from "../useApi";
import { FindingCard } from "./PaymentDetail";

export function ReconciliationView() {
  const [, query] = useRoute();
  const [rule, setRule] = useState(query.get("rule") ?? "");
  const [severity, setSeverity] = useState(query.get("severity") ?? "");
  const [status, setStatus] = useState(query.get("status") ?? "open");
  const [expanded, setExpanded] = useState<string>();
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<Error>();
  const payload = { ruleId: rule || undefined, severity: severity || undefined, status: status || undefined, limit: 500 };
  const page = useApi<FindingsPage>("listFindings", payload, [rule, severity, status]);

  const rerun = async () => {
    setRunning(true);
    setErr(undefined);
    try {
      await call("rerunReconciliation");
      page.reload();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setRunning(false);
    }
  };
  const update = (k: "rule" | "severity" | "status", v: string) => {
    if (k === "rule") setRule(v);
    if (k === "severity") setSeverity(v);
    if (k === "status") setStatus(v);
    setQuery({ rule: k === "rule" ? v : rule, severity: k === "severity" ? v : severity, status: k === "status" ? v : status });
  };

  const run = page.data?.run;
  return (
    <>
      <div className="row">
        <h1>Reconciliation</h1>
        {run && (
          <span className="muted small">
            Run {run.id.slice(0, 16)} · {run.paymentsEvaluated} payments as of {dateTime(run.asOf)} · by {run.triggeredBy}
          </span>
        )}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-primary" onClick={rerun} disabled={running}>
          {running ? "Running 14 rules…" : "Re-run reconciliation"}
        </button>
      </div>
      {err && <ErrorState error={err} />}
      {run && (
        <Panel title="Configuration used">
          <div className="row small muted">
            <span>FX tolerance {run.config.fxToleranceBps} bps</span>·<span>fee tolerance {run.config.feeToleranceMinor} minor units</span>·<span>stale after {run.config.staleAfterMinutes} min</span>·
            <span>confirmation window {run.config.confirmationWindowMinutes} min</span>·<span>duplicate window {run.config.duplicateWindowMinutes} min</span>
            {run.config.disabledRules.length > 0 && <span>· disabled: {run.config.disabledRules.join(", ")}</span>}
            <a href="#/settings">Change</a>
          </div>
          <p className="faint small">Input digest {run.inputDigest}. The same inputs and configuration always produce the same findings.</p>
        </Panel>
      )}
      <Panel>
        <div className="filters">
          <label className="field">
            Rule
            <select value={rule} onChange={(e) => update("rule", e.target.value)}>
              <option value="">All rules</option>
              {page.data?.rules.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Severity
            <select value={severity} onChange={(e) => update("severity", e.target.value)}>
              <option value="">Any</option>
              {["critical", "high", "medium", "low", "info"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Status
            <select value={status} onChange={(e) => update("status", e.target.value)}>
              <option value="">Any</option>
              <option>open</option>
              <option>acknowledged</option>
              <option>resolved</option>
            </select>
          </label>
        </div>
      </Panel>
      <Panel>
        {page.error ? (
          <ErrorState error={page.error} retry={page.reload} />
        ) : !page.data ? (
          <Loading what="Loading findings" />
        ) : page.data.items.length === 0 ? (
          <Empty title={page.data.run ? "No findings match" : "Reconciliation has not run yet"}>{page.data.run ? null : <a href="#/import">Import data to start</a>}</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Severity</th>
                  <th>Finding</th>
                  <th>Payment</th>
                  <th>Expected</th>
                  <th>Observed</th>
                  <th>Difference</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {page.data.items.map((f) => (
                  <Fragment key={f.id}>
                    <tr className="clickable" onClick={() => setExpanded(expanded === f.id ? undefined : f.id)}>
                      <td>
                        <SeverityBadge severity={f.severity} />
                      </td>
                      <td>
                        {f.title}
                        {f.demo && <Badge tone="demo">demo</Badge>}
                      </td>
                      <td className="mono small">
                        <a
                          href={`#/payments/${encodeURIComponent(f.paymentId)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            go(`payments/${encodeURIComponent(f.paymentId)}`);
                          }}
                        >
                          {f.paymentId}
                        </a>
                      </td>
                      <td className="small">{f.expected}</td>
                      <td className="small">{f.observed}</td>
                      <td className="small">{f.difference ?? "—"}</td>
                      <td>
                        <Badge tone={f.status === "open" ? "warn" : "neutral"}>{f.status}</Badge>
                      </td>
                    </tr>
                    {expanded === f.id && (
                      <tr>
                        <td colSpan={7}>
                          <FindingCard f={f} onChange={page.reload} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {page.data && (
        <Panel title="The 14 rules">
          <table>
            <tbody>
              {page.data.rules.map((r) => (
                <tr key={r.id}>
                  <td style={{ width: 220 }}>{r.title}</td>
                  <td className="small muted">{r.description}</td>
                  <td>
                    <Badge tone={r.determinism === "deterministic" ? "good" : "info"}>{r.determinism}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </>
  );
}
