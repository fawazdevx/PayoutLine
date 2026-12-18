import { useState } from "react";
import { call } from "../api";
import { Badge, Empty, ErrorState, Loading, Panel } from "../components/ui";
import { dateTime } from "../format";
import { go } from "../router";
import type { ImportHistory, ImportPreview, ImportResult } from "../types";
import { useApi } from "../useApi";

type Kind = "provider_events" | "ledger" | "engineering";
const KINDS: Array<[Kind, string, string]> = [
  ["provider_events", "Provider events", "Webhook or report exports from payment, FX, on-ramp and payout providers."],
  ["ledger", "Ledger entries", "Your internal double-entry ledger export, so reconciliation can compare money posted with money moved."],
  ["engineering", "Engineering changes", "Deployments, PRs, commits and builds, so incidents can be checked against what changed."],
];

const TEMPLATES: Record<Kind, string> = {
  provider_events: [
    "event_id,payment_id,provider_ref,stage,status,occurred_at,amount,currency,counter_amount,counter_currency,fx_rate,provider,corridor,endpoint,webhook_processor,error_code,error_message",
    "evt-1001,PAY-001,,funding,succeeded,2026-12-17T09:00:00Z,100.00,USD,,,,Example Pay,US-NG,,,,",
    "evt-1002,PAY-001,,fx_conversion,succeeded,2026-12-17T09:00:12Z,100.00,USD,153247.12,NGN,1532.4712,Example Pay,US-NG,,,,",
    "evt-1003,PAY-001,EXP-77A1,payout_instruction,pending,2026-12-17T09:00:30Z,153247.12,NGN,,,,Example Pay,US-NG,/v2/payouts,payout-webhooks@2.13.4,,",
  ].join("\n"),
  ledger: [
    "entry_ref,payment_ref,account,direction,amount,currency,entry_type,posted_at",
    "JE-1,PAY-001,customer_balances:USD,debit,100.00,USD,reservation,2026-12-17T09:00:07Z",
    "JE-2,PAY-001,payout_clearing:USD,credit,100.00,USD,reservation,2026-12-17T09:00:07Z",
  ].join("\n"),
  engineering: [
    "change_id,kind,service,version,title,occurred_at,author,jira_key,url",
    "deploy-42,deployment,payout-webhooks,2.14.0,Deploy payout-webhooks 2.14.0,2026-12-17T13:58:00Z,a.person,OPS-12,",
  ].join("\n"),
};

type Step = "kind" | "file" | "map" | "done";

export function ImportView({ onChange }: { onChange: () => void }) {
  const [step, setStep] = useState<Step>("kind");
  const [kind, setKind] = useState<Kind>("provider_events");
  const [fileName, setFileName] = useState("");
  const [content, setContent] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [preview, setPreview] = useState<ImportPreview>();
  const [mapping, setMapping] = useState<ImportPreview["mapping"]>();
  const [result, setResult] = useState<ImportResult>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error>();
  const [over, setOver] = useState(false);
  const history = useApi<ImportHistory>("importHistory", {}, [result?.job.id]);

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setErr(undefined);
    try {
      await f();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  };

  const readFile = async (f: File) => {
    if (f.size > 5 * 1024 * 1024) {
      setErr(new Error(`${f.name} is ${(f.size / 1024 / 1024).toFixed(1)} MB; the limit is 5 MB per file. Split it and import the parts.`));
      return;
    }
    setFileName(f.name);
    setContent(await f.text());
    if (!sourceName) setSourceName(f.name.replace(/\.[^.]+$/, ""));
  };

  const doPreview = (m?: ImportPreview["mapping"]) =>
    run(async () => {
      const p = await call<ImportPreview>("previewImport", {
        fileName,
        content,
        kind,
        sourceName: sourceName || undefined,
        mapping: m ? { fields: m.fields, amountUnit: m.amountUnit, assumeOffset: m.assumeOffset, defaultProvider: m.defaultProvider, defaultRoute: m.defaultRoute } : undefined,
      });
      setPreview(p);
      setMapping(p.mapping);
      setStep("map");
    });

  const doImport = () =>
    run(async () => {
      if (!mapping) return;
      const r = await call<ImportResult>("executeImport", {
        fileName,
        content,
        kind,
        sourceName: sourceName || fileName,
        mapping: { fields: mapping.fields, amountUnit: mapping.amountUnit, assumeOffset: mapping.assumeOffset, defaultProvider: mapping.defaultProvider, defaultRoute: mapping.defaultRoute },
      });
      setResult(r);
      setStep("done");
      onChange();
    });

  const reset = () => {
    setStep("kind");
    setContent("");
    setFileName("");
    setPreview(undefined);
    setResult(undefined);
    setErr(undefined);
  };

  const steps: Array<[Step, string]> = [
    ["kind", "1 · Dataset"],
    ["file", "2 · File"],
    ["map", "3 · Map and validate"],
    ["done", "4 · Result"],
  ];
  const idx = steps.findIndex(([s]) => s === step);

  return (
    <>
      <h1>Data import</h1>
      <Panel>
        <div className="steps">
          {steps.map(([s, l], i) => (
            <span key={s} className={`step ${s === step ? "active" : i < idx ? "done" : ""}`}>
              {l}
            </span>
          ))}
        </div>

        {step === "kind" && (
          <div className="grid grid-3">
            {KINDS.map(([k, l, help]) => (
              <button
                type="button"
                key={k}
                className="metric"
                onClick={() => {
                  setKind(k);
                  setStep("file");
                }}
              >
                <strong style={{ color: "var(--text)" }}>{l}</strong>
                <span className="muted small">{help}</span>
              </button>
            ))}
          </div>
        )}

        {step === "file" && (
          <div className="stack">
            {/* biome-ignore lint/a11y/noStaticElementInteractions: drag-and-drop target; the file input inside is the keyboard path */}
            <div
              className={`dropzone ${over ? "over" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const f = e.dataTransfer.files[0];
                if (f) void readFile(f);
              }}
            >
              <p>Drop a CSV, JSON or JSONL file here, or</p>
              <input type="file" accept=".csv,.json,.jsonl,.ndjson" onChange={(e) => e.target.files?.[0] && readFile(e.target.files[0])} aria-label="Choose file" />
              {fileName && (
                <p className="small">
                  {fileName} · {content.length.toLocaleString()} characters
                </p>
              )}
              <p className="faint small">Up to 5 MB and 20,000 rows. Timestamps need a timezone (or set one in the next step). Amounts are read as exact decimals.</p>
            </div>
            <div className="row">
              <label className="field" style={{ flex: 1 }}>
                Source name
                <input value={sourceName} onChange={(e) => setSourceName(e.target.value)} placeholder="e.g. Provider A payout webhooks" maxLength={120} />
              </label>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const blob = new Blob([TEMPLATES[kind]], { type: "text/csv" });
                  const a = document.createElement("a");
                  a.href = URL.createObjectURL(blob);
                  a.download = `payoutline-${kind}-template.csv`;
                  a.click();
                }}
              >
                Download template
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setFileName(`${kind}-sample.csv`);
                  setContent(TEMPLATES[kind]);
                  setSourceName(sourceName || "Sample");
                }}
              >
                Use sample rows
              </button>
            </div>
            <div className="row">
              <button type="button" className="btn" onClick={() => setStep("kind")}>
                Back
              </button>
              <button type="button" className="btn btn-primary" disabled={!content || busy} onClick={() => doPreview()}>
                {busy ? "Reading…" : "Preview"}
              </button>
            </div>
          </div>
        )}

        {step === "map" && preview && mapping && (
          <div className="stack">
            <div className="row">
              <Badge>{preview.format}</Badge>
              <span>{preview.totalRows} rows</span>
              <Badge tone="good">{preview.valid} valid</Badge>
              {preview.rejected > 0 && <Badge tone="bad">{preview.rejected} rejected</Badge>}
              {preview.duplicates > 0 && <Badge tone="info">{preview.duplicates} already imported</Badge>}
              {preview.errorCount > 0 && <span className="muted small">{preview.errorCount} issues</span>}
            </div>
            {preview.missingRequired.length > 0 && <div className="callout">Map the required fields: {preview.missingRequired.join(", ")}</div>}
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>PayoutLine field</th>
                    <th>Your column</th>
                    <th>Meaning</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.canonicalFields.map((f) => (
                    <tr key={f.field}>
                      <td className="mono small">
                        {f.field} {f.required && <Badge tone="warn">required</Badge>}
                      </td>
                      <td>
                        <select
                          value={mapping.fields[f.field] ?? ""}
                          onChange={(e) => {
                            const fields = { ...mapping.fields };
                            if (e.target.value) fields[f.field] = e.target.value;
                            else delete fields[f.field];
                            setMapping({ ...mapping, fields });
                          }}
                          aria-label={`Column for ${f.field}`}
                        >
                          <option value="">— not mapped —</option>
                          {preview.columns.map((c) => (
                            <option key={c}>{c}</option>
                          ))}
                        </select>
                      </td>
                      <td className="muted small">{f.help}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="filters">
              <label className="field">
                Amounts are in
                <select value={mapping.amountUnit} onChange={(e) => setMapping({ ...mapping, amountUnit: e.target.value as "major" | "minor" })}>
                  <option value="major">major units (12.34)</option>
                  <option value="minor">minor units (1234)</option>
                </select>
              </label>
              <label className="field">
                Timestamps without a timezone are
                <select value={mapping.assumeOffset ?? ""} onChange={(e) => setMapping({ ...mapping, assumeOffset: e.target.value || undefined })}>
                  <option value="">rejected</option>
                  <option value="Z">UTC</option>
                  <option value="+01:00">UTC+01:00</option>
                  <option value="+03:00">UTC+03:00</option>
                  <option value="-05:00">UTC−05:00</option>
                </select>
              </label>
              {kind === "provider_events" && (
                <label className="field">
                  Provider when not in the file
                  <input value={mapping.defaultProvider ?? ""} onChange={(e) => setMapping({ ...mapping, defaultProvider: e.target.value || undefined })} />
                </label>
              )}
              <button type="button" className="btn" onClick={() => doPreview(mapping)} disabled={busy}>
                Re-validate
              </button>
            </div>
            {preview.errors.length > 0 && (
              <details open={preview.valid === 0}>
                <summary>
                  Row issues ({preview.errorCount}
                  {preview.errorCount > preview.errors.length ? `, first ${preview.errors.length}` : ""})
                </summary>
                <table>
                  <tbody>
                    {preview.errors.map((e, i) => (
                      <tr key={`${e.row}-${e.field}-${i}`}>
                        <td className="num">row {e.row}</td>
                        <td>
                          <Badge tone={e.level === "warning" ? "warn" : "bad"}>{e.level ?? "error"}</Badge>
                        </td>
                        <td className="mono small">{e.field}</td>
                        <td className="small">{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
            <div className="row">
              <button type="button" className="btn" onClick={() => setStep("file")}>
                Back
              </button>
              <button type="button" className="btn btn-primary" disabled={busy || preview.missingRequired.length > 0 || preview.valid === 0} onClick={doImport}>
                {busy ? "Importing and analysing…" : `Import ${preview.valid - preview.duplicates} new rows`}
              </button>
              <span className="faint small">Rejected rows are kept as raw records so they can be fixed and reprocessed; they never enter analysis.</span>
            </div>
          </div>
        )}

        {step === "done" && result && (
          <div className="stack">
            <div className="row">
              <Badge tone="good">{result.job.imported} imported</Badge>
              <Badge tone="info">{result.job.duplicates} duplicates skipped</Badge>
              {result.job.rejected > 0 && <Badge tone="bad">{result.job.rejected} rejected</Badge>}
            </div>
            {result.pipeline && (
              <p>
                Analysis rebuilt: {result.pipeline.payments} payments, {result.pipeline.findings} findings, {result.pipeline.incidents} incidents.
              </p>
            )}
            <div className="row">
              <button type="button" className="btn btn-primary" onClick={() => go("")}>
                Open Command Center
              </button>
              <button type="button" className="btn" onClick={reset}>
                Import another file
              </button>
            </div>
          </div>
        )}
        {err && <ErrorState error={err} />}
      </Panel>

      <Panel title="Webhooks">
        <p className="small muted">
          Providers can push events to PayoutLine's web trigger, signed with HMAC-SHA256 over <code>timestamp.delivery.body</code> in <code>x-payoutline-signature: v1=&lt;hex&gt;</code>, with
          <code> x-payoutline-timestamp</code> (Unix seconds, ±5 minutes) and a unique <code>x-payoutline-delivery</code> id. Replayed deliveries are acknowledged without reprocessing. Generate the
          signing secret in <a href="#/settings">Settings</a>.
        </p>
      </Panel>

      <Panel title="Import history">
        {history.loading && !history.data ? (
          <Loading />
        ) : history.error ? (
          <ErrorState error={history.error} retry={history.reload} />
        ) : !history.data?.jobs.length ? (
          <Empty title="No imports yet" />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>File</th>
                  <th>Kind</th>
                  <th className="num">Imported</th>
                  <th className="num">Duplicates</th>
                  <th className="num">Rejected</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {history.data.jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="mono small">{dateTime(j.createdAt)}</td>
                    <td>
                      {j.fileName} {j.demo && <Badge tone="demo">demo</Badge>}
                    </td>
                    <td className="muted">{j.kind.replace("_", " ")}</td>
                    <td className="num">{j.imported}</td>
                    <td className="num">{j.duplicates}</td>
                    <td className="num">{j.rejected}</td>
                    <td className="small muted">{j.createdBy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
