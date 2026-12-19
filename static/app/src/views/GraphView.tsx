import cytoscape, { type Core, type ElementDefinition } from "cytoscape";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, EdgeBadge, Empty, ErrorState, Loading, Panel } from "../components/ui";
import { go, replaceRoute } from "../router";
import type { EvidenceGraph, GraphEdge, GraphNode, IncidentList } from "../types";
import { useApi } from "../useApi";

const NODE_COLOR: Record<string, string> = {
  payment: "#7cc49a",
  leg: "#3d7a6e",
  event: "#2a5660",
  ledger: "#5fb3a8",
  provider: "#8cc0cf",
  route: "#64748b",
  service: "#c9a76b",
  blockchain_tx: "#7fc8d6",
  customer: "#94a3b8",
  deployment: "#d98a6a",
  pull_request: "#e3a98e",
  commit: "#ecc8b4",
  jira: "#5b9bd5",
  confluence: "#79b8e0",
  incident: "#e8a33d",
  finding: "#e0675f",
  team: "#b5c96a",
};
const EDGE_COLOR: Record<string, string> = { verified: "#7cc49a", inferred: "#8cc0cf", suggested: "#e8a33d", unresolved: "#64748b" };
const STATUSES = ["verified", "inferred", "suggested", "unresolved"] as const;

export function GraphCanvas({ graph, height = 620 }: { graph: EvidenceGraph; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const cy = useRef<Core | undefined>(undefined);
  const [show, setShow] = useState<Record<string, boolean>>({ verified: true, inferred: true, suggested: true, unresolved: true });
  // Dense graphs start without raw events and customer ids, so the incident structure shows.
  const [hideEvents, setHideEvents] = useState(graph.nodes.length > 80);
  const [selected, setSelected] = useState<{ node?: GraphNode; edge?: GraphEdge }>();

  const elements = useMemo<ElementDefinition[]>(() => {
    const edges = graph.edges.filter((e) => show[e.status]);
    const hiddenNodes = new Set(hideEvents ? graph.nodes.filter((n) => n.type === "event" || n.type === "customer").map((n) => n.id) : []);
    const visibleEdges = edges.filter((e) => !hiddenNodes.has(e.source) && !hiddenNodes.has(e.target));
    const used = new Set(visibleEdges.flatMap((e) => [e.source, e.target]));
    const nodes = graph.nodes.filter((n) => !hiddenNodes.has(n.id) && (used.has(n.id) || graph.edges.length === 0 || n.type === "payment" || n.type === "incident"));
    // Past 25 payments, payment nodes go small and unlabelled; selecting one shows its details.
    const dense = nodes.filter((n) => n.type === "payment").length > 25;
    return [
      ...nodes.map((n) => ({
        data: {
          id: n.id,
          label: dense && n.type === "payment" ? "" : n.label.length > 42 ? `${n.label.slice(0, 40)}…` : n.label,
          small: dense && n.type === "payment" ? 1 : 0,
          type: n.type,
          color: NODE_COLOR[n.type] ?? "#64748b",
          missing: n.meta.missing ? 1 : 0,
        },
      })),
      ...visibleEdges.map((e) => ({ data: { id: e.id, source: e.source, target: e.target, label: e.relation.replace(/_/g, " "), status: e.status, color: EDGE_COLOR[e.status] } })),
    ];
  }, [graph, show, hideEvents]);

  useEffect(() => {
    if (!ref.current) return;
    const instance = cytoscape({
      container: ref.current,
      elements,
      wheelSensitivity: 0.25,
      minZoom: 0.15,
      maxZoom: 3,
      style: [
        {
          selector: "node",
          style: {
            "background-color": "data(color)",
            label: "data(label)",
            color: "#d5dcd8",
            "font-size": 9,
            // Labels appear as you zoom in, instead of overlapping when zoomed out.
            "min-zoomed-font-size": 8,
            "text-valign": "bottom",
            "text-margin-y": 4,
            width: 18,
            height: 18,
            "text-wrap": "ellipsis",
            "text-max-width": "140px",
            "border-width": 0,
          },
        },
        { selector: "node[type = 'payment'], node[type = 'incident']", style: { width: 30, height: 30, "font-size": 11, "font-weight": 600, color: "#eef0ea" } },
        { selector: "node[small = 1]", style: { width: 12, height: 12 } },
        { selector: "node[missing = 1]", style: { "background-opacity": 0.15, "border-width": 1.5, "border-style": "dashed", "border-color": "#94a3b8" } },
        {
          selector: "edge",
          style: { width: 1.4, "line-color": "data(color)", "target-arrow-color": "data(color)", "target-arrow-shape": "triangle", "arrow-scale": 0.7, "curve-style": "bezier", opacity: 0.85 },
        },
        { selector: "edge[status = 'suggested']", style: { "line-style": "dashed", width: 2.2 } },
        { selector: "edge[status = 'unresolved']", style: { "line-style": "dotted" } },
        { selector: ":selected", style: { "border-width": 3, "border-color": "#ffffff", "line-color": "#ffffff", "target-arrow-color": "#ffffff" } },
      ],
      layout: { name: "cose", animate: false, nodeRepulsion: () => 9000, idealEdgeLength: () => 70, padding: 30, randomize: false },
    });
    instance.on("tap", "node", (ev) => setSelected({ node: graph.nodes.find((n) => n.id === ev.target.id()) }));
    instance.on("tap", "edge", (ev) => setSelected({ edge: graph.edges.find((e) => e.id === ev.target.id()) }));
    instance.on("tap", (ev) => {
      if (ev.target === instance) setSelected(undefined);
    });
    instance.on("dbltap", "node", (ev) => {
      const id = ev.target.id() as string;
      if (id.startsWith("payment:")) go(`payments/${encodeURIComponent(id.slice(8))}`);
      if (id.startsWith("incident:")) go(`incidents/${encodeURIComponent(id.slice(9))}`);
    });
    cy.current = instance;
    return () => instance.destroy();
  }, [elements, graph]);

  if (graph.nodes.length === 0) return <Empty title="Nothing to draw">No records are connected to this item yet.</Empty>;

  const counts = Object.fromEntries(STATUSES.map((s) => [s, graph.edges.filter((e) => e.status === s).length]));
  return (
    <div className="graph-wrap" style={{ height }}>
      <div ref={ref} style={{ position: "absolute", inset: 0 }} aria-label="Evidence graph" role="img" />
      <div className="graph-tools">
        {STATUSES.map((s) => (
          <button
            type="button"
            key={s}
            className={`btn btn-sm ${show[s] ? "" : "faint"}`}
            aria-pressed={show[s]}
            onClick={() => setShow({ ...show, [s]: !show[s] })}
            style={{ borderColor: show[s] ? EDGE_COLOR[s] : undefined }}
          >
            {s} {counts[s]}
          </button>
        ))}
        <button type="button" className="btn btn-sm" aria-pressed={!hideEvents} onClick={() => setHideEvents(!hideEvents)}>
          {hideEvents ? "Show events and customers" : "Hide events and customers"}
        </button>
        <button type="button" className="btn btn-sm" onClick={() => cy.current?.fit(undefined, 30)}>
          Fit
        </button>
        <button type="button" className="btn btn-sm" onClick={() => cy.current?.zoom(cy.current.zoom() * 1.25)} aria-label="Zoom in">
          +
        </button>
        <button type="button" className="btn btn-sm" onClick={() => cy.current?.zoom(cy.current.zoom() / 1.25)} aria-label="Zoom out">
          −
        </button>
      </div>
      <div className="graph-side">
        {!selected ? (
          <div className="small muted stack">
            <span>Select a node or edge. Double-click a payment or incident to open it.</span>
            <span>
              <EdgeBadge status="verified" /> shared identifier in source records
            </span>
            <span>
              <EdgeBadge status="inferred" /> derived from evidence (statistics, same service and version)
            </span>
            <span>
              <EdgeBadge status="suggested" /> a hypothesis, not a conclusion
            </span>
            <span>
              <EdgeBadge status="unresolved" /> expected but not found
            </span>
          </div>
        ) : selected.node ? (
          <div className="stack small">
            <div className="row">
              <Badge>{selected.node.type.replace(/_/g, " ")}</Badge>
            </div>
            <strong style={{ wordBreak: "break-word" }}>{selected.node.label}</strong>
            <dl className="kv" style={{ gridTemplateColumns: "1fr" }}>
              {Object.entries(selected.node.meta)
                .filter(([, v]) => v !== undefined && v !== "")
                .map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd className="mono">{String(v)}</dd>
                  </div>
                ))}
            </dl>
          </div>
        ) : selected.edge ? (
          <div className="stack small">
            <div className="row">
              <EdgeBadge status={selected.edge.status} /> <strong>{selected.edge.relation.replace(/_/g, " ")}</strong>
            </div>
            <p>{selected.edge.reason}</p>
            {selected.edge.evidence.length > 0 && (
              <>
                <h3>Evidence</h3>
                <div className="mono faint" style={{ wordBreak: "break-all" }}>
                  {selected.edge.evidence.join(", ")}
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function GraphView({ kind, id }: { kind?: "payment" | "incident"; id?: string }) {
  const incidents = useApi<IncidentList>("listIncidents");
  const g = useApi<EvidenceGraph | null>(kind && id ? "graph" : "listIncidents", kind && id ? { kind, id } : {}, [kind, id]);
  const [ref, setRef] = useState(id ?? "");
  // With no selection, open the most severe incident so the graph is never blank.
  const first = incidents.data?.[0]?.id;
  useEffect(() => {
    if (!kind && !id && first) replaceRoute(`graph/incident/${encodeURIComponent(first)}`);
  }, [kind, id, first]);

  return (
    <>
      <div className="row">
        <h1>Evidence graph</h1>
        {kind && id && (
          <span className="muted small">
            {kind} {id}
          </span>
        )}
      </div>
      <Panel>
        <div className="filters">
          <label className="field">
            Incident
            <select value={kind === "incident" ? id : ""} onChange={(e) => e.target.value && go(`graph/incident/${encodeURIComponent(e.target.value)}`)}>
              <option value="">Choose an incident…</option>
              {incidents.data?.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field" style={{ flex: 1 }}>
            or a payment id
            <input
              value={ref}
              onChange={(e) => setRef(e.target.value)}
              placeholder="PMT-…"
              onKeyDown={(e) => e.key === "Enter" && ref.trim() && go(`graph/payment/${encodeURIComponent(ref.trim())}`)}
            />
          </label>
          <button type="button" className="btn" disabled={!ref.trim()} onClick={() => go(`graph/payment/${encodeURIComponent(ref.trim())}`)}>
            Show
          </button>
        </div>
      </Panel>
      {!kind || !id ? (
        <Panel>
          <Empty title="Choose an incident or a payment">The graph shows how records connect, and how each connection is known.</Empty>
        </Panel>
      ) : g.loading && !g.data ? (
        <Loading what="Building graph" />
      ) : g.error ? (
        <ErrorState error={g.error} retry={g.reload} />
      ) : g.data && "nodes" in g.data ? (
        <GraphCanvas graph={g.data} />
      ) : null}
    </>
  );
}
