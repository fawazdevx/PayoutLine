import { useState } from "react";
import { call } from "../api";
import { LifecycleRail } from "../components/LifecycleRail";
import { Badge, Empty, ErrorState, Loading, Panel, SeverityBadge } from "../components/ui";
import { ago, dateTime, duration, label, money, moneyList, time } from "../format";
import { go } from "../router";
import type { CommandCenter as CC } from "../types";
import type { Loadable } from "../useApi";

export function CommandCenter({ state }: { state: Loadable<CC> }) {
  if (state.loading && !state.data) return <Loading what="Loading the command center" />;
  if (state.error) return <ErrorState error={state.error} retry={state.reload} />;
  const d = state.data;
  if (!d) return null;
  if (d.empty) return <FirstRun onDone={state.reload} />;

  const byState = Object.fromEntries(d.totals.byState.map((s) => [s.state, s]));
  const exposure = d.exposure.categories.filter((c) => c.count > 0);

  return (
    <>
      <div className="row">
        <h1>Command Center</h1>
        <span className="muted small">
          {d.totals.payments} payments · as of {dateTime(d.asOf)}
          {d.demoClock ? " (demo clock)" : ""}
        </span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-sm" onClick={state.reload} disabled={state.loading}>
          {state.loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      <LifecycleRail stages={d.lifecycle} total={d.totals.payments} />

      <div className="grid grid-4">
        <Metric label="Stuck" tone="warn" count={byState.stuck?.count ?? 0} amounts={byState.stuck?.amounts} onClick={() => go("payments?states=stuck")} />
        <Metric label="Failed" tone="bad" count={byState.failed?.count ?? 0} amounts={byState.failed?.amounts} onClick={() => go("payments?states=failed")} />
        <Metric label="Unverified" tone="warn" count={byState.unverified?.count ?? 0} amounts={byState.unverified?.amounts} onClick={() => go("payments?states=unverified")} />
        <Metric label="Completed" tone="good" count={byState.completed?.count ?? 0} amounts={byState.completed?.amounts} onClick={() => go("payments?states=completed")} />
      </div>

      <div className="grid grid-3">
        <Panel title="Active incidents" className="span-2" actions={<a href="#/incidents">All incidents</a>}>
          {d.incidents.length === 0 ? (
            <Empty title="No incident cohorts">Problem payments are not concentrated in any shared attribute.</Empty>
          ) : (
            <div className="stack">
              {d.incidents.map((i) => (
                <a key={i.id} href={`#/incidents/${encodeURIComponent(i.id)}`} className="metric" style={{ cursor: "pointer" }}>
                  <div className="row">
                    <SeverityBadge severity={i.severity} />
                    <Badge>{i.status}</Badge>
                    <strong style={{ color: "var(--text)" }}>{i.title}</strong>
                  </div>
                  <div className="muted small">
                    {i.payments} payments since {time(i.onsetAt)} UTC · exposure {i.exposure.map((e) => money(e)).join(" · ")}
                  </div>
                  {i.leadingHypothesis && (
                    <div className="small">
                      Leading hypothesis <Badge tone={i.leadingHypothesis.strength === "strong" ? "accent" : "neutral"}>{i.leadingHypothesis.strength}</Badge> {i.leadingHypothesis.title}{" "}
                      <span className="faint">({i.leadingHypothesis.status === "hypothesis" ? "not confirmed" : i.leadingHypothesis.status})</span>
                    </div>
                  )}
                </a>
              ))}
            </div>
          )}
        </Panel>

        <Panel title="Financial exposure" actions={<a href="#/reports">Exposure report</a>}>
          {exposure.length === 0 ? (
            <Empty title="No open exposure" />
          ) : (
            <table>
              <tbody>
                {exposure.map((c) => (
                  <tr key={c.category}>
                    <td>
                      {c.label}
                      <div className="faint small">{c.count} payments</div>
                    </td>
                    <td className="num">
                      {c.amounts.map((a) => (
                        <div key={a.currency}>{money(a)}</div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="faint small" style={{ marginTop: 10 }}>
            Per currency, never summed across currencies. Each payment counts once; potential duplicates are shown apart.
          </p>
        </Panel>
      </div>

      <div className="grid grid-2">
        <Panel title="Payments started per hour (UTC)">
          <HourChart series={d.series} />
        </Panel>
        <Panel title="Reconciliation" actions={<a href="#/reconciliation">Open findings</a>}>
          <div className="row" style={{ marginBottom: 10 }}>
            <strong style={{ fontSize: 22 }}>{d.findings.open}</strong> <span className="muted">open findings</span>
            {(["critical", "high", "medium", "low"] as const).map((s) =>
              d.findings.bySeverity[s] ? (
                <span key={s} className="row" style={{ gap: 4 }}>
                  <SeverityBadge severity={s} /> {d.findings.bySeverity[s]}
                </span>
              ) : null,
            )}
          </div>
          <table>
            <tbody>
              {d.findings.byRule.map((r) => (
                <tr key={r.ruleId} className="clickable" onClick={() => go(`reconciliation?rule=${r.ruleId}`)}>
                  <td>{r.title}</td>
                  <td className="num">{r.open}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>

      <div className="grid grid-2">
        <Panel title="Provider reliability">
          <Reliability rows={d.providers} />
        </Panel>
        <Panel title="Corridor reliability">
          <Reliability rows={d.corridors} />
        </Panel>
      </div>

      <div className="grid grid-2">
        <Panel title="Data freshness" actions={<a href="#/import">Import data</a>}>
          <dl className="kv">
            <div>
              <dt>Latest event received</dt>
              <dd>
                {dateTime(d.freshness.latestEventIngestedAt)}
                <div className="faint small">{ago(d.freshness.latestEventIngestedAt, d.asOf)}</div>
              </dd>
            </div>
            <div>
              <dt>Latest event occurred</dt>
              <dd>{dateTime(d.freshness.latestEventOccurredAt)}</dd>
            </div>
            <div>
              <dt>Last analysis</dt>
              <dd>{dateTime(d.freshness.lastRebuild?.at)}</dd>
            </div>
          </dl>
          <table style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>Source</th>
                <th>Connection</th>
                <th>Last import</th>
              </tr>
            </thead>
            <tbody>
              {d.freshness.sources.map((s) => (
                <tr key={s.id}>
                  <td>
                    {s.name} {s.demo && <Badge tone="demo">demo</Badge>}
                  </td>
                  <td className="muted">{label(s.connection)}</td>
                  <td>{s.lastImportAt ? `${dateTime(s.lastImportAt)} · ${s.lastImported} new` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="Recent activity">
          {d.recentActivity.length === 0 ? (
            <Empty title="No activity yet" />
          ) : (
            <table>
              <tbody>
                {d.recentActivity.map((a, i) => (
                  <tr key={`${a.at}${i}`}>
                    <td className="mono faint">{dateTime(a.at)}</td>
                    <td>{a.action}</td>
                    <td className="muted small">{a.actor}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>
    </>
  );
}

function Metric({ label: l, count, amounts, tone, onClick }: { label: string; count: number; amounts?: Array<{ amount: string; currency: string }>; tone: string; onClick: () => void }) {
  return (
    <button type="button" className={`metric tone-${count ? tone : "neutral"}`} onClick={onClick}>
      <span className="m-label">{l}</span>
      <span className="m-value">{count}</span>
      <span className="m-sub">
        {moneyList(amounts).map((m) => (
          <span key={m}>{m}</span>
        ))}
      </span>
    </button>
  );
}

function Reliability({ rows }: { rows: CC["providers"] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th className="num">Payments</th>
            <th className="num">Problems</th>
            <th className="num">Completion</th>
            <th className="num">Median time</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="clickable" onClick={() => go(`payments?provider=${encodeURIComponent(r.name)}`)}>
              <td>{r.name}</td>
              <td className="num">{r.total}</td>
              <td className="num" style={{ color: r.problems ? "var(--warn)" : undefined }}>
                {r.problems}
              </td>
              <td className="num">{r.completionPct ? `${r.completionPct}%` : "—"}</td>
              <td className="num">{duration(r.medianCompletionSeconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HourChart({ series }: { series: CC["series"] }) {
  if (!series.length) return <Empty title="No payments" />;
  const W = 600;
  const H = 150;
  const pad = 22;
  const max = Math.max(...series.map((s) => s.started), 1);
  const bw = (W - pad) / series.length;
  return (
    <>
      <svg className="chart" viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label="Payments started and problem payments per hour">
        {series.map((s, i) => {
          const h = (s.started / max) * (H - 10);
          const p = (s.problems / max) * (H - 10);
          const x = pad + i * bw + 2;
          return (
            <g key={s.hour}>
              <title>{`${s.hour.slice(11, 16)} UTC — ${s.started} started, ${s.problems} with problems`}</title>
              <rect x={x} y={H - h} width={bw - 4} height={h} rx={2} fill="#2f6b4f" />
              <rect x={x} y={H - p} width={bw - 4} height={p} rx={2} fill="var(--warn)" />
              {i % 2 === 0 && (
                <text x={x + (bw - 4) / 2} y={H + 14} fill="var(--faint)" fontSize="10" textAnchor="middle">
                  {s.hour.slice(11, 13)}
                </text>
              )}
            </g>
          );
        })}
        <text x={0} y={12} fill="var(--faint)" fontSize="10">
          {max}
        </text>
      </svg>
      <div className="legend">
        <span>
          <i style={{ background: "#2f6b4f" }} />
          started
        </span>
        <span>
          <i style={{ background: "var(--warn)" }} />
          now stuck, failed, unverified or reversed
        </span>
      </div>
    </>
  );
}

function FirstRun({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error>();
  const seed = async () => {
    setBusy(true);
    setErr(undefined);
    try {
      await call("seedDemo");
      onDone();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="No payment data yet">
      <div className="stack">
        <p>PayoutLine reconstructs payments from your provider events, ledger exports and engineering changes. Nothing here is fabricated: until you import data, there is nothing to show.</p>
        <div className="row">
          <a className="btn btn-primary" href="#/import">
            Import data
          </a>
          <button type="button" className="btn" onClick={seed} disabled={busy}>
            {busy ? "Loading demo dataset…" : "Load the synthetic demo dataset"}
          </button>
          <span className="faint small">Admins only. Demo records are labelled everywhere and can be removed in Settings.</span>
        </div>
        {err && <ErrorState error={err} />}
      </div>
    </Panel>
  );
}
