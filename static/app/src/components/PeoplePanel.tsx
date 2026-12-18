import { useState } from "react";
import { call } from "../api";
import type { People } from "../types";
import { useApi } from "../useApi";
import { Badge, ErrorState, Loading, Panel } from "./ui";

type Role = "viewer" | "analyst" | "admin";
interface Found {
  accountId: string;
  displayName: string;
}
type SearchResult = { status: "ok"; data: Found[] } | { status: string; reason: string };

const ROLE_HELP: Record<Role, string> = {
  viewer: "reads everything, changes nothing",
  analyst: "imports data, decides incidents and hypotheses, creates Jira issues",
  admin: "also settings, roles, webhook secret and demo data",
};

/** Who can do what: the default role for everyone, and named grants. Admin only. */
export function PeoplePanel({ onChange }: { onChange: () => void }) {
  const people = useApi<People>("listPeople");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<SearchResult>();
  const [manualId, setManualId] = useState("");
  const [grantRole, setGrantRole] = useState<Role>("analyst");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Error>();
  const [msg, setMsg] = useState<string>();

  const act = async (f: () => Promise<string>) => {
    setBusy(true);
    setErr(undefined);
    setMsg(undefined);
    try {
      setMsg(await f());
      people.reload();
      onChange();
    } catch (e) {
      setErr(e as Error);
    } finally {
      setBusy(false);
    }
  };
  const grant = (accountId: string, role: Role | null, name?: string) =>
    act(async () => {
      await call("setPersonRole", { accountId, role });
      return role ? `${name ?? accountId} is now ${role}.` : `${name ?? accountId} is back to the default role.`;
    });

  if (people.loading && !people.data) return <Loading what="Loading people" />;
  if (people.error) return <ErrorState error={people.error} retry={people.reload} />;
  const p = people.data;
  if (!p) return null;

  return (
    <Panel title="People and roles">
      <p className="small muted">{p.note}</p>
      {msg && <div className="callout info">{msg}</div>}
      {err && <ErrorState error={err} />}

      <label className="field" style={{ maxWidth: 420 }}>
        Default role for everyone else on the site
        <select
          value={p.defaultRole}
          disabled={busy}
          onChange={(e) =>
            act(async () => {
              await call("updateSettings", { defaultRole: e.target.value });
              return `Default role is now ${e.target.value}.`;
            })
          }
        >
          <option value="viewer">viewer — {ROLE_HELP.viewer}</option>
          <option value="analyst">analyst — {ROLE_HELP.analyst}</option>
        </select>
      </label>

      <h3 style={{ marginTop: 14 }}>Granted roles</h3>
      {p.names.status !== "ok" && p.grants.length > 0 && <p className="faint small">Names unavailable ({p.names.status}): showing account ids.</p>}
      <table>
        <thead>
          <tr>
            <th>Person</th>
            <th>Role</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {p.grants.map((g) => (
            <tr key={g.accountId}>
              <td>
                {g.displayName ?? <code>{g.accountId}</code>}
                {g.accountId === p.you && <span className="faint"> (you)</span>}
              </td>
              <td>
                <select
                  value={g.role}
                  disabled={busy || g.accountId === p.you}
                  aria-label={`Role for ${g.displayName ?? g.accountId}`}
                  onChange={(e) => grant(g.accountId, e.target.value as Role, g.displayName)}
                >
                  <option value="viewer">viewer</option>
                  <option value="analyst">analyst</option>
                  <option value="admin">admin</option>
                </select>
              </td>
              <td className="num">
                {g.accountId !== p.you && (
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => grant(g.accountId, null, g.displayName)}>
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
          {p.grants.length === 0 && (
            <tr>
              <td colSpan={3} className="muted small">
                No one has a granted role. Everyone has the default role; Jira administrators are admins.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <h3 style={{ marginTop: 14 }}>Grant a role</h3>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <label className="field">
          Role
          <select value={grantRole} onChange={(e) => setGrantRole(e.target.value as Role)}>
            <option value="viewer">viewer</option>
            <option value="analyst">analyst</option>
            <option value="admin">admin</option>
          </select>
        </label>
        <form
          className="row"
          style={{ alignItems: "flex-end" }}
          onSubmit={(e) => {
            e.preventDefault();
            act(async () => {
              setFound(await call<SearchResult>("searchPeople", { query }));
              return "";
            });
          }}
        >
          <label className="field">
            Find a person
            <input type="search" value={query} placeholder="Name or email" onChange={(e) => setQuery(e.target.value)} />
          </label>
          <button type="submit" className="btn" disabled={busy || !query.trim()}>
            Search
          </button>
        </form>
      </div>
      {found && found.status === "ok" && "data" in found && (
        <ul className="plain" style={{ marginTop: 8 }}>
          {found.data.map((u) => (
            <li key={u.accountId} className="row">
              <span>{u.displayName}</span>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy || u.accountId === p.you} onClick={() => grant(u.accountId, grantRole, u.displayName)}>
                Make {grantRole}
              </button>
            </li>
          ))}
        </ul>
      )}
      {found && found.status !== "ok" && "reason" in found && (
        <p className="small">
          <Badge tone="warn">{found.status}</Badge> {found.reason}
        </p>
      )}
      <details style={{ marginTop: 8 }}>
        <summary className="small">Grant by account id</summary>
        <form
          className="row"
          style={{ alignItems: "flex-end", marginTop: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            grant(manualId.trim(), grantRole);
            setManualId("");
          }}
        >
          <label className="field">
            Atlassian account id
            <input value={manualId} onChange={(e) => setManualId(e.target.value)} pattern="[A-Za-z0-9:_\-]{1,128}" placeholder="e.g. 5b10a2844c20165700ede21g" />
          </label>
          <button type="submit" className="btn" disabled={busy || !manualId.trim()}>
            Make {grantRole}
          </button>
        </form>
      </details>
    </Panel>
  );
}
