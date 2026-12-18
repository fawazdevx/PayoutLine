import { useState } from "react";
import { call } from "../api";
import { Badge, ErrorState } from "./ui";

interface Draft {
  summary: string;
  description: string;
  demo: boolean;
  draftId: string;
}
type Result = { status: string; reason?: string; data?: { key?: string; url?: string; link?: unknown; issue?: { key: string; url: string } }; link?: { jiraKey: string; jiraUrl?: string } };

/**
 * Creating a Jira issue is the one write outside PayoutLine: the exact draft is
 * shown first, and nothing is sent until the person confirms.
 */
export function JiraActions({
  targetType,
  targetId,
  links,
  onChange,
}: {
  targetType: "payment" | "incident";
  targetId: string;
  links: Array<{ jiraKey: string; jiraUrl?: string; relation: string }>;
  onChange: () => void;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [projectKey, setProjectKey] = useState("");
  const [linkKey, setLinkKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error>();
  const [msg, setMsg] = useState<string>();

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setErr(undefined);
    setMsg(undefined);
    try {
      await f();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  };
  const describe = (r: Result, ok: string) => (r.status === "ok" ? ok : `${r.status.replace(/_/g, " ")}: ${r.reason ?? ""}`);

  return (
    <div className="stack">
      <div>
        <h3>Linked Jira issues</h3>
        {links.length === 0 ? (
          <p className="muted small">None yet.</p>
        ) : (
          <div className="row" style={{ marginTop: 6 }}>
            {links.map((l) =>
              l.jiraUrl ? (
                <a key={l.jiraKey} href={l.jiraUrl} target="_blank" rel="noreferrer">
                  <Badge tone="accent">{l.jiraKey}</Badge>
                </a>
              ) : (
                <Badge key={l.jiraKey} tone="accent">
                  {l.jiraKey}
                </Badge>
              ),
            )}
          </div>
        )}
      </div>
      <div className="row">
        <input placeholder="Existing issue key, e.g. OPS-123" value={linkKey} onChange={(e) => setLinkKey(e.target.value)} aria-label="Jira issue key to link" />
        <button
          type="button"
          className="btn"
          disabled={busy || !linkKey.trim()}
          onClick={() =>
            run(async () => {
              const r = await call<Result>("linkJiraIssue", { targetType, targetId, jiraKey: linkKey });
              setMsg(describe(r, `Linked ${linkKey.toUpperCase()}.`));
              if (r.status === "ok") {
                setLinkKey("");
                onChange();
              }
            })
          }
        >
          Link issue
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(async () => setDraft(await call<Draft>("draftIssue", { targetType, targetId })))}>
          Draft a Jira issue…
        </button>
      </div>
      {msg && <div className="callout info">{msg}</div>}
      {err && <ErrorState error={err} />}
      {draft && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-label="Review Jira issue">
          <div className="modal">
            <h2>Review before creating</h2>
            <p className="muted small">This creates an issue on your Jira site as you. Nothing is sent until you confirm.</p>
            <label className="field">
              Summary
              <input value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} maxLength={250} />
            </label>
            <div>
              <h3>Description</h3>
              <pre className="draft">{draft.description}</pre>
            </div>
            {draft.demo && <div className="callout">This is demo data. The issue will carry the payoutline-demo label.</div>}
            <label className="field">
              Project key
              <input value={projectKey} onChange={(e) => setProjectKey(e.target.value.toUpperCase())} placeholder="OPS" />
            </label>
            {err && <ErrorState error={err} />}
            <div className="row">
              <span style={{ flex: 1 }} />
              <button type="button" className="btn" onClick={() => setDraft(undefined)} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !/^[A-Z][A-Z0-9_]{0,19}$/.test(projectKey)}
                onClick={() =>
                  run(async () => {
                    const r = await call<Result>("createJiraIssue", { targetType, targetId, projectKey, summary: draft.summary, draftId: draft.draftId, confirmed: true });
                    setMsg(describe(r, `Created ${r.data?.key ?? "issue"} and linked it.`));
                    setDraft(undefined);
                    if (r.status === "ok") onChange();
                  })
                }
              >
                {busy ? "Creating…" : `Create in ${projectKey || "…"}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
