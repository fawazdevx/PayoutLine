import { useState } from "react";
import { label, money } from "../format";
import { go } from "../router";
import type { CommandCenter } from "../types";
import { Badge } from "./ui";

type Stage = CommandCenter["lifecycle"][number];

const STAGE_NAME: Record<string, string> = {
  funding: "Funding",
  authorization: "Authorization",
  ledger_reservation: "Ledger hold",
  fx_conversion: "FX",
  stablecoin_settlement: "Stablecoin",
  payout_instruction: "Payout sent",
  recipient_institution: "Recipient bank",
  recipient_credit: "Credited",
};

/**
 * Where money stops: the main payment lifecycle as one rail, each station
 * showing how many payments reached it and how many problem payments stopped
 * there. Selecting a station lists those payments.
 */
export function LifecycleRail({ stages, total }: { stages: Stage[]; total: number }) {
  const worst = stages.reduce<Stage | undefined>((m, s) => (s.stopped > (m?.stopped ?? 0) ? s : m), undefined);
  const [open, setOpen] = useState<string | undefined>(worst?.stage);
  const [showAll, setShowAll] = useState(false);
  const max = Math.max(1, ...stages.map((s) => s.stopped));
  const selected = stages.find((s) => s.stage === open);
  const stoppedTotal = stages.reduce((n, s) => n + s.stopped, 0);

  return (
    <section className="rail-panel" aria-labelledby="rail-title">
      <div className="rail-head">
        <h2 id="rail-title">Where money stops</h2>
        <p className="muted small">
          {stoppedTotal === 0 ? `All ${total} payments are moving or complete.` : `${stoppedTotal} of ${total} payments have a problem. Each is placed at the furthest stage it reached.`}
        </p>
      </div>
      <ol className="rail">
        {stages.map((s, i) => {
          const reachedPct = total ? s.reached / total : 0;
          const size = s.stopped ? 10 + Math.round((s.stopped / max) * 18) : 0;
          return (
            <li key={s.stage} className={`station${s.stopped ? " has-stop" : ""}${open === s.stage ? " open" : ""}`} style={{ "--i": i } as React.CSSProperties}>
              <button
                type="button"
                className="station-btn"
                aria-expanded={open === s.stage}
                aria-controls="rail-detail"
                onClick={() => {
                  setOpen(open === s.stage ? undefined : s.stage);
                  setShowAll(false);
                }}
              >
                <span className="station-track" aria-hidden="true">
                  <span className="station-fill" style={{ transform: `scaleX(${reachedPct})` }} />
                </span>
                <span className="station-node" aria-hidden="true">
                  {s.stopped > 0 && <span className="stop-mark" style={{ width: size, height: size }} />}
                </span>
                <span className="station-name">{STAGE_NAME[s.stage] ?? label(s.stage)}</span>
                <span className="station-count">
                  <span className="reached">{s.reached}</span> reached
                </span>
                <span className={`station-stop${s.stopped ? "" : " none"}`}>{s.stopped ? `${s.stopped} stopped` : "none stopped"}</span>
              </button>
            </li>
          );
        })}
      </ol>

      <div id="rail-detail" className="rail-detail" aria-live="polite">
        {selected && selected.stopped > 0 ? (
          <>
            <div className="row">
              <strong>
                {selected.stopped} payments stopped at {STAGE_NAME[selected.stage] ?? label(selected.stage)}
              </strong>
              <span className="muted small">{selected.stoppedAmounts.map((a) => money(a)).join(" · ")}</span>
              <span style={{ flex: 1 }} />
              <button type="button" className="btn btn-sm" onClick={() => go("payments?states=stuck,failed,partially_completed,reversed,returned,unverified")}>
                All problem payments
              </button>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Payment</th>
                    <th>State</th>
                    <th>Provider</th>
                    <th>Corridor</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {(showAll ? selected.sample : selected.sample.slice(0, 8)).map((p) => (
                    <tr key={p.id} className="clickable" onClick={() => go(`payments/${encodeURIComponent(p.id)}`)}>
                      <td className="mono">
                        <a href={`#/payments/${encodeURIComponent(p.id)}`} onClick={(e) => e.stopPropagation()}>
                          {p.id}
                        </a>
                      </td>
                      <td>
                        <Badge tone={p.state === "failed" ? "bad" : "warn"}>{label(p.state)}</Badge>
                      </td>
                      <td>{p.provider}</td>
                      <td>{p.corridor ?? "—"}</td>
                      <td className="num">{p.amount ? money(p.amount) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row small">
              <span className="faint">
                Showing {showAll ? Math.min(selected.sample.length, selected.stopped) : Math.min(8, selected.stopped)} most recent of {selected.stopped}.
              </span>
              {selected.sample.length > 8 && (
                <button type="button" className="btn btn-sm" onClick={() => setShowAll(!showAll)}>
                  {showAll ? "Show fewer" : `Show ${selected.sample.length}`}
                </button>
              )}
            </div>
          </>
        ) : (
          <p className="muted small">{selected ? "No payments stopped at this stage." : "Select a stage to see the payments that stopped there."}</p>
        )}
      </div>
    </section>
  );
}
