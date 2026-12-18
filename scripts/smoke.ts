/** Calls every operation the UI uses against a running harness and checks each answers ok. */
const base = process.argv[2] ?? "http://127.0.0.1:4317";
const callApi = async (name: string, payload: unknown = {}) => {
  const r = await fetch(`${base}/api/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  // biome-ignore lint/suspicious/noExplicitAny: smoke script reads loosely shaped responses
  return (await r.json()) as { ok: boolean; data?: any; error?: { code: string; message: string } };
};
let failed = 0;
const check = async (label: string, name: string, payload: unknown = {}, expectOk = true) => {
  const r = await callApi(name, payload);
  const pass = r.ok === expectOk;
  if (!pass) failed++;
  console.log(`${pass ? "✓" : "✗"} ${label}${r.ok ? "" : ` → ${r.error?.code}: ${r.error?.message}`}`);
  return r.data;
};
const cc = await check("command center", "commandCenter");
const page = await check("payment search (stuck, sorted by amount)", "searchPayments", { states: ["stuck"], sort: "amount", dir: "desc", limit: 50 });
const pid = page?.items?.[0]?.id;
await check("payment search by text", "searchPayments", { text: "PMT-1217-B001" });
await check(`payment detail ${pid}`, "paymentDetail", { id: pid });
await check("payment detail scenario F", "paymentDetail", { id: "PMT-1217-F001" });
await check("unknown payment is not_found", "paymentDetail", { id: "nope" }, false);
const findings = await check("findings (open)", "listFindings", { status: "open", limit: 500 });
const incidents = await check("incidents", "listIncidents");
const iid = incidents?.[0]?.id;
await check(`incident detail ${iid}`, "incidentDetail", { id: iid });
await check("operational context", "operationalContext", { id: iid });
await check("incident graph", "graph", { kind: "incident", id: iid });
await check("payment graph", "graph", { kind: "payment", id: "PMT-1217-A001" });
await check("import history", "importHistory");
await check("import preview (sample)", "previewImport", {
  fileName: "s.csv",
  kind: "ledger",
  content: "entry_ref,payment_ref,account,direction,amount,currency,entry_type,posted_at\nJE-1,P-1,a:USD,debit,1.00,USD,reservation,2026-12-17T09:00:00Z",
});
for (const type of ["operations", "exposure", "reconciliation", "provider"]) await check(`report ${type}`, "generateReport", { type });
const rep = await check("report incident", "generateReport", { type: "incident", scope: iid });
await check("report as markdown", "getReport", { id: rep?.id, as: "markdown" });
await check("report as csv", "getReport", { id: rep?.id, as: "csv" });
await check("report list", "listReports");
await check("settings", "settings");
const draft = await check("draft Jira issue", "draftIssue", { targetType: "incident", targetId: iid });
await check("create Jira issue from a changed draft is refused", "createJiraIssue", { targetType: "incident", targetId: iid, projectKey: "OPS", draftId: "drf_stale", confirmed: true }, false);
await check("create Jira issue without a site → result says not_configured", "createJiraIssue", { targetType: "incident", targetId: iid, projectKey: "OPS", draftId: draft?.draftId, confirmed: true });
await check("invalid input rejected", "searchPayments", { limit: 99999 }, false);
console.log(`\n${failed ? `${failed} failed` : "all passed"} · ${cc?.totals?.payments} payments, ${findings?.total} open findings, ${incidents?.length} incidents`);
process.exit(failed ? 1 : 0);

export {};
