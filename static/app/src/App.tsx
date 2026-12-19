import type { ReactElement } from "react";
import { useEffect, useState } from "react";
import { hostContext, isLocal } from "./api";
import { Badge } from "./components/ui";
import { useRoute } from "./router";
import type { CommandCenter as CC } from "./types";
import { useApi } from "./useApi";
import { CommandCenter } from "./views/CommandCenter";
import { GraphView } from "./views/GraphView";
import { ImportView } from "./views/ImportView";
import { IncidentDetailView, IncidentsView } from "./views/Incidents";
import { IssuePanel } from "./views/IssuePanel";
import { PaymentDetailView } from "./views/PaymentDetail";
import { PaymentsView } from "./views/Payments";
import { ReconciliationView } from "./views/Reconciliation";
import { ReportsView } from "./views/Reports";
import { SettingsView } from "./views/Settings";

const NAV: Array<[string, string]> = [
  ["", "Command Center"],
  ["payments", "Payments"],
  ["reconciliation", "Reconciliation"],
  ["incidents", "Incidents"],
  ["graph", "Evidence graph"],
  ["import", "Data import"],
  ["reports", "Reports"],
  ["settings", "Settings"],
];

const Logo = () => (
  <svg viewBox="0 0 32 32" aria-hidden>
    <rect width="32" height="32" rx="7" fill="#133c44" />
    <path d="M5 16h22" stroke="#7cc49a" strokeWidth="2.2" strokeLinecap="round" />
    <circle cx="9" cy="16" r="3" fill="#0a262b" stroke="#7cc49a" strokeWidth="2" />
    <circle cx="16" cy="16" r="3" fill="#0a262b" stroke="#7cc49a" strokeWidth="2" />
    <circle cx="23" cy="16" r="3.6" fill="#e8a33d" />
  </svg>
);

export function App() {
  const [module, setModule] = useState<{ moduleKey?: string; issueKey?: string } | undefined>();
  useEffect(() => {
    hostContext().then(setModule, () => setModule({ moduleKey: "payoutline-home" }));
  }, []);
  if (!module) return null;
  if (module.moduleKey === "payoutline-issue-panel") return <IssuePanel issueKey={module.issueKey} />;
  return <Shell />;
}

function Shell() {
  const [parts] = useRoute();
  const section = parts[0] ?? "";
  const cc = useApi<CC>("commandCenter", {}, [section]);
  const openIncidents = cc.data?.incidents.filter((i) => i.status !== "resolved").length ?? 0;

  let view: ReactElement;
  switch (section) {
    case "payments":
      view = parts[1] ? <PaymentDetailView id={parts[1]} /> : <PaymentsView />;
      break;
    case "reconciliation":
      view = <ReconciliationView />;
      break;
    case "incidents":
      view = parts[1] ? <IncidentDetailView id={parts[1]} /> : <IncidentsView />;
      break;
    case "graph":
      view = <GraphView kind={(parts[1] as "payment" | "incident") ?? undefined} id={parts[2]} />;
      break;
    case "import":
      view = <ImportView onChange={cc.reload} />;
      break;
    case "reports":
      view = <ReportsView reportId={parts[1]} />;
      break;
    case "settings":
      view = <SettingsView onChange={cc.reload} />;
      break;
    default:
      view = <CommandCenter state={cc} />;
  }

  return (
    <div className="app">
      <nav className="sidebar" aria-label="PayoutLine">
        <div className="brand">
          <Logo /> PayoutLine
        </div>
        {NAV.map(([path, name]) => (
          <a key={path} href={`#/${path}`} className={`nav-item ${section === path ? "active" : ""}`}>
            {name}
            {path === "incidents" && openIncidents > 0 && <span className="nav-count">{openIncidents}</span>}
          </a>
        ))}
        <div className="sidebar-foot">
          {isLocal ? "Local harness · Atlassian not connected" : "Running in Jira"}
          <br />
          Analysis clock {cc.data?.asOf ? `${cc.data.asOf.slice(0, 16).replace("T", " ")} UTC` : "—"}
        </div>
      </nav>
      <div className="main">
        {cc.data?.demo && (
          <div className="demo-banner" role="note">
            <Badge tone="demo">Demo data</Badge>
            Synthetic records for demonstration. None of these payments are real{cc.data.demoClock ? `; the analysis clock is pinned to ${cc.data.asOf.slice(0, 16).replace("T", " ")} UTC` : ""}.
          </div>
        )}
        <div className="content">{view}</div>
      </div>
    </div>
  );
}
