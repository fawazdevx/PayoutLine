import { useEffect, useState } from "react";
import { Badge, Empty, ErrorState, Loading, Panel, StateBadge } from "../components/ui";
import { dateTime, money } from "../format";
import { go, setQuery, useRoute } from "../router";
import type { PaymentPage } from "../types";
import { useApi } from "../useApi";

const STATES = ["completed", "in_flight", "stuck", "failed", "partially_completed", "reversed", "returned", "unverified"] as const;
const PAGE = 50;
type SortKey = "lastEventAt" | "firstEventAt" | "amount" | "state" | "provider" | "id";

export function PaymentsView() {
  const [, query] = useRoute();
  const [text, setText] = useState(query.get("q") ?? "");
  const [debounced, setDebounced] = useState(text);
  const [states, setStates] = useState<string[]>(query.get("states")?.split(",").filter(Boolean) ?? []);
  const [provider, setProvider] = useState(query.get("provider") ?? "");
  const [currency, setCurrency] = useState(query.get("currency") ?? "");
  const [corridor, setCorridor] = useState(query.get("corridor") ?? "");
  const [incidentId] = useState(query.get("incident") ?? "");
  const [sort, setSort] = useState<SortKey>("lastEventAt");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    setOffset(0);
    setQuery({
      q: debounced || undefined,
      states: states.join(",") || undefined,
      provider: provider || undefined,
      currency: currency || undefined,
      corridor: corridor || undefined,
      incident: incidentId || undefined,
    });
  }, [debounced, states, provider, currency, corridor, incidentId]);

  const payload = {
    text: debounced || undefined,
    states: states.length ? states : undefined,
    provider: provider || undefined,
    currency: currency || undefined,
    corridor: corridor || undefined,
    incidentId: incidentId || undefined,
    sort,
    dir,
    limit: PAGE,
    offset,
  };
  const page = useApi<PaymentPage>("searchPayments", payload, [JSON.stringify(payload)]);

  const toggleState = (s: string) => setStates((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  const sortBy = (k: SortKey) => {
    if (sort === k) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setSort(k);
      setDir(k === "id" || k === "provider" ? "asc" : "desc");
    }
  };
  const arrow = (k: SortKey) => (sort === k ? (dir === "asc" ? " ↑" : " ↓") : "");

  return (
    <>
      <div className="row">
        <h1>Payments</h1>
        {page.data && <span className="muted small">{page.data.total} matching</span>}
      </div>
      <Panel>
        <div className="filters">
          <input type="search" placeholder="Payment id, provider ref, end-to-end ref, tx hash, wallet…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search payments" />
          <input placeholder="Provider" value={provider} onChange={(e) => setProvider(e.target.value)} aria-label="Provider" style={{ width: 130 }} />
          <input placeholder="Currency" value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} aria-label="Currency" style={{ width: 96 }} />
          <input placeholder="Corridor" value={corridor} onChange={(e) => setCorridor(e.target.value.toUpperCase())} aria-label="Corridor" style={{ width: 100 }} />
        </div>
        <div className="row" style={{ marginTop: 10, gap: 6 }}>
          {STATES.map((s) => (
            <button type="button" key={s} className={`btn btn-sm ${states.includes(s) ? "btn-primary" : ""}`} aria-pressed={states.includes(s)} onClick={() => toggleState(s)}>
              {s.replace(/_/g, " ")}
            </button>
          ))}
          {incidentId && <Badge tone="accent">incident {incidentId.slice(0, 14)}…</Badge>}
        </div>
      </Panel>
      <Panel>
        {page.error ? (
          <ErrorState error={page.error} retry={page.reload} />
        ) : !page.data ? (
          <Loading what="Searching" />
        ) : page.data.items.length === 0 ? (
          <Empty title="No payments match">{debounced ? <p>No payment carries a reference containing “{debounced}”.</p> : <p>Change the filters, or import data.</p>}</Empty>
        ) : (
          <>
            <div className="table-wrap" style={{ opacity: page.loading ? 0.6 : 1 }}>
              <table>
                <thead>
                  <tr>
                    <th className="sortable" onClick={() => sortBy("id")}>
                      Payment{arrow("id")}
                    </th>
                    <th className="sortable" onClick={() => sortBy("state")}>
                      State{arrow("state")}
                    </th>
                    <th className="sortable num" onClick={() => sortBy("amount")}>
                      Amount{arrow("amount")}
                    </th>
                    <th className="sortable" onClick={() => sortBy("provider")}>
                      Provider{arrow("provider")}
                    </th>
                    <th>Corridor</th>
                    <th className="sortable" onClick={() => sortBy("lastEventAt")}>
                      Last event{arrow("lastEventAt")}
                    </th>
                    <th>Signals</th>
                  </tr>
                </thead>
                <tbody>
                  {page.data.items.map((p) => (
                    <tr key={p.id} className="clickable" onClick={() => go(`payments/${encodeURIComponent(p.id)}`)}>
                      <td className="mono">
                        {p.id} {p.demo && <Badge tone="demo">demo</Badge>}
                      </td>
                      <td>
                        <StateBadge state={p.state} />
                      </td>
                      <td className="num">{money(p.originalAmount)}</td>
                      <td>{p.provider}</td>
                      <td>{p.corridor ?? "—"}</td>
                      <td className="mono small">{dateTime(p.lastEventAt)}</td>
                      <td>
                        <div className="row" style={{ gap: 4 }}>
                          {p.findingCount > 0 && <Badge tone="warn">{p.findingCount} findings</Badge>}
                          {p.incidentIds.length > 0 && <Badge tone="accent">incident</Badge>}
                          {p.flagCodes.slice(0, 2).map((f) => (
                            <Badge key={f}>{f.replace(/_/g, " ")}</Badge>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <span className="muted small">
                {offset + 1}–{Math.min(offset + PAGE, page.data.total)} of {page.data.total}
              </span>
              <span style={{ flex: 1 }} />
              <button type="button" className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                Previous
              </button>
              <button type="button" className="btn btn-sm" disabled={offset + PAGE >= page.data.total} onClick={() => setOffset(offset + PAGE)}>
                Next
              </button>
            </div>
          </>
        )}
      </Panel>
    </>
  );
}
