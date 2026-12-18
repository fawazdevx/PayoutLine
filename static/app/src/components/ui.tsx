import type { ReactNode } from "react";
import { ApiError } from "../api";

export function Badge({ tone = "neutral", children, title }: { tone?: "neutral" | "good" | "warn" | "bad" | "info" | "accent" | "demo"; children: ReactNode; title?: string }) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  );
}

const STATE_TONE: Record<string, "good" | "warn" | "bad" | "info" | "neutral"> = {
  completed: "good",
  in_flight: "info",
  stuck: "warn",
  unverified: "warn",
  failed: "bad",
  partially_completed: "warn",
  reversed: "bad",
  returned: "bad",
};

export const StateBadge = ({ state }: { state: string }) => <Badge tone={STATE_TONE[state] ?? "neutral"}>{state.replace(/_/g, " ")}</Badge>;

const SEV_TONE: Record<string, "bad" | "warn" | "info" | "neutral"> = { critical: "bad", high: "bad", medium: "warn", low: "info", info: "neutral" };
export const SeverityBadge = ({ severity }: { severity: string }) => <Badge tone={SEV_TONE[severity] ?? "neutral"}>{severity}</Badge>;

const EDGE_TONE: Record<string, "good" | "info" | "warn" | "neutral"> = { verified: "good", inferred: "info", suggested: "warn", unresolved: "neutral" };
export const EdgeBadge = ({ status }: { status: string }) => <Badge tone={EDGE_TONE[status] ?? "neutral"}>{status}</Badge>;

export function Loading({ what = "Loading" }: { what?: string }) {
  return (
    <div className="state" role="status">
      <span className="spinner" aria-hidden /> {what}…
    </div>
  );
}

export function ErrorState({ error, retry }: { error: Error; retry?: () => void }) {
  const code = error instanceof ApiError ? error.code : "error";
  return (
    <div className="state state-error" role="alert">
      <strong>{code === "forbidden" ? "Not allowed" : code === "not_found" ? "Not found" : "Something went wrong"}</strong>
      <p>{error.message}</p>
      {error instanceof ApiError && error.issues?.length ? (
        <ul>
          {error.issues.map((i) => (
            <li key={i.path + i.message}>
              <code>{i.path || "input"}</code>: {i.message}
            </li>
          ))}
        </ul>
      ) : null}
      {retry && (
        <button type="button" className="btn" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="state state-empty">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

export function Panel({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      {(title || actions) && (
        <header className="panel-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="panel-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Kv({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: Array<[T, string]>; value: T; onChange: (t: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([k, l]) => (
        <button type="button" role="tab" aria-selected={value === k} key={k} className={value === k ? "tab active" : "tab"} onClick={() => onChange(k)}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function KindTag({ kind }: { kind: "fact" | "interpretation" | "calculation" }) {
  const t = kind === "fact" ? "good" : kind === "calculation" ? "info" : "warn";
  return <Badge tone={t}>{kind === "interpretation" ? "interpretation" : kind}</Badge>;
}
