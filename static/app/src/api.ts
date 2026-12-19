export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; issues?: Array<{ path: string; message: string }> } };

/** Inside Jira the Forge bridge carries calls; on localhost the harness exposes the same handlers over HTTP. */
export const isLocal = typeof location !== "undefined" && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

/**
 * The Forge bridge throws when imported outside an Atlassian iframe, so it is
 * loaded only when needed; the local harness never touches it.
 */
const bridge = () => import("@forge/bridge");

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public issues?: Array<{ path: string; message: string }>,
  ) {
    super(message);
  }
}

export async function call<T>(name: string, payload: Record<string, unknown> = {}): Promise<T> {
  let res: ApiResult<T>;
  if (isLocal) {
    const r = await fetch(`/api/${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    res = (await r.json()) as ApiResult<T>;
  } else {
    res = (await (await bridge()).invoke(name, payload)) as ApiResult<T>;
  }
  if (!res.ok) throw new ApiError(res.error.code, res.error.message, res.error.issues);
  return res.data;
}

export interface HostContext {
  moduleKey?: string;
  issueKey?: string;
  siteUrl?: string;
}

export async function hostContext(): Promise<HostContext> {
  if (isLocal) {
    const q = new URLSearchParams(location.search);
    return { moduleKey: q.get("module") ?? "payoutline-home", issueKey: q.get("issue") ?? undefined };
  }
  const c = await (await bridge()).view.getContext();
  const ext = c.extension as { issue?: { key?: string } };
  return { moduleKey: c.moduleKey, issueKey: ext.issue?.key, siteUrl: c.siteUrl };
}
