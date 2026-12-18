import { useEffect, useState } from "react";
import { call } from "../api";
import { PeoplePanel } from "../components/PeoplePanel";
import { Badge, ErrorState, Loading, Panel } from "../components/ui";
import type { SettingsView as SV } from "../types";
import { useApi } from "../useApi";

const RULES = [
  "missing_leg",
  "duplicate_event",
  "duplicate_settlement",
  "amount_mismatch",
  "fx_discrepancy",
  "fee_discrepancy",
  "missing_confirmation",
  "stale_state",
  "inconsistent_provider_ref",
  "partial_settlement",
  "reversed_payment",
  "ledger_inconsistency",
  "unexpected_transition",
  "broken_relationship",
];

export function SettingsView({ onChange }: { onChange: () => void }) {
  const s = useApi<SV>("settings");
  const [recon, setRecon] = useState<SV["settings"]["recon"]>();
  const [mask, setMask] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>();
  const [err, setErr] = useState<Error>();
  const [secret, setSecret] = useState<string>();

  useEffect(() => {
    if (s.data) {
      setRecon(s.data.settings.recon);
      setMask(s.data.settings.maskCustomerData);
    }
  }, [s.data]);

  const act = async (f: () => Promise<string | undefined>) => {
    setBusy(true);
    setErr(undefined);
    setMsg(undefined);
    try {
      setMsg(await f());
      s.reload();
      onChange();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  };

  if (s.loading && !s.data) return <Loading what="Loading settings" />;
  if (s.error) return <ErrorState error={s.error} retry={s.reload} />;
  if (!s.data || !recon) return null;
  const admin = s.data.role === "admin";
  const num = (k: keyof typeof recon, l: string, unit: string) => (
    <label className="field">
      {l}
      <span className="row" style={{ gap: 6 }}>
        <input
          type="number"
          min={0}
          step={1}
          value={recon[k] as number}
          disabled={!admin}
          onChange={(e) => setRecon({ ...recon, [k]: Number.parseInt(e.target.value || "0", 10) })}
          style={{ width: 110 }}
        />
        <span className="faint">{unit}</span>
      </span>
    </label>
  );

  return (
    <>
      <div className="row">
        <h1>Settings</h1>
        <Badge tone={admin ? "accent" : "neutral"}>your role: {s.data.role}</Badge>
      </div>
      {!admin && (
        <div className="callout info">
          Only workspace admins can change settings and roles. Jira administrators are always admins; ask one to grant you the analyst role to import data and act on incidents.
        </div>
      )}
      {msg && <div className="callout info">{msg}</div>}
      {err && <ErrorState error={err} />}

      <Panel
        title="Reconciliation tolerances"
        actions={
          admin && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await call("updateSettings", { recon, maskCustomerData: mask });
                  return "Saved. Analysis rebuilt with the new configuration.";
                })
              }
            >
              Save and re-run
            </button>
          )
        }
      >
        <div className="filters">
          {num("fxToleranceBps", "FX tolerance", "basis points")}
          {num("feeToleranceMinor", "Fee tolerance", "minor units")}
          {num("staleAfterMinutes", "Stuck after", "minutes")}
          {num("confirmationWindowMinutes", "Confirmation window", "minutes")}
          {num("duplicateWindowMinutes", "Duplicate window", "minutes")}
        </div>
        <h3 style={{ marginTop: 14 }}>Rules</h3>
        <div className="row" style={{ marginTop: 6 }}>
          {RULES.map((r) => {
            const on = !recon.disabledRules.includes(r as never);
            return (
              <button
                type="button"
                key={r}
                className={`btn btn-sm ${on ? "" : "faint"}`}
                disabled={!admin}
                aria-pressed={on}
                onClick={() => setRecon({ ...recon, disabledRules: on ? [...recon.disabledRules, r as never] : recon.disabledRules.filter((x) => x !== r) })}
              >
                {on ? "✓ " : ""}
                {r.replace(/_/g, " ")}
              </button>
            );
          })}
        </div>
        <h3 style={{ marginTop: 14 }}>Fee schedules</h3>
        <table>
          <tbody>
            {Object.entries(recon.feeSchedules).map(([p, f]) => (
              <tr key={p}>
                <td>{p}</td>
                <td className="num">{f.bps} bps</td>
                <td className="num">+ {f.fixedMinor} minor units</td>
              </tr>
            ))}
            {Object.keys(recon.feeSchedules).length === 0 && (
              <tr>
                <td className="muted small">No fee schedules: fee checks compare provider fees with ledger fees only.</td>
              </tr>
            )}
          </tbody>
        </table>
      </Panel>

      {admin && <PeoplePanel onChange={onChange} />}

      <Panel title="Privacy">
        <label className="row">
          <input type="checkbox" checked={mask} disabled={!admin} onChange={(e) => setMask(e.target.checked)} /> Mask wallet addresses in lists and agent answers
        </label>
        <p className="faint small">Customer identifiers are always pseudonymized at import. Raw payloads are visible to admins only.</p>
      </Panel>

      <Panel title="Webhook signing secret">
        <p className="small">Status: {s.data.webhookSecretConfigured ? <Badge tone="good">configured</Badge> : <Badge tone="warn">not configured</Badge>}</p>
        {admin && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              act(async () => {
                const r = await call<{ secret: string }>("rotateWebhookSecret");
                setSecret(r.secret);
                return "New secret generated. Copy it now; it will not be shown again.";
              })
            }
          >
            {s.data.webhookSecretConfigured ? "Rotate secret" : "Generate secret"}
          </button>
        )}
        {secret && <pre className="draft">{secret}</pre>}
      </Panel>

      <Panel title="Demo data">
        <p className="small muted">The synthetic dataset covers scenarios A–G. Removing it deletes only records flagged demo; imported data is untouched.</p>
        {admin && (
          <div className="row">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await call("resetDemo", { reseed: true });
                  return "Demo data reset and reseeded.";
                })
              }
            >
              Reset and reseed demo
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await call("resetDemo", { reseed: false });
                  return "Demo data removed.";
                })
              }
            >
              Remove demo data
            </button>
          </div>
        )}
      </Panel>
    </>
  );
}
