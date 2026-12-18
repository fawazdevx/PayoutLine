import {
  ACCOUNT_ID_RE,
  type AtlassianClient,
  type CreateIssueInput,
  type DevArtifact,
  type IntegrationResult,
  JIRA_KEY_RE,
  type JiraIssueRef,
  type JiraProject,
  type JiraUser,
  type Runbook,
  textToAdf,
} from "./client";

export interface HttpLike {
  status: number;
  json(): Promise<unknown>;
}

/**
 * The raw calls, injected so the parsing and error handling below can be
 * tested against recorded response shapes. In Forge every call runs as the
 * current user, so Atlassian permissions apply to what PayoutLine can see.
 */
export interface AtlassianFetcher {
  jira(path: string, init?: { method: "GET" | "POST"; body?: unknown }): Promise<HttpLike>;
  confluence(path: string): Promise<HttpLike>;
  teamworkGraph(query: string, variables: Record<string, unknown>): Promise<HttpLike>;
  cloudId(): string | undefined;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function failure<T>(status: number, source: string, what: string): IntegrationResult<T> {
  if (status === 401 || status === 403) return { status: "unauthorized", reason: `${what}: the app or your account lacks permission (HTTP ${status})`, source };
  if (status === 404) return { status: "unavailable", reason: `${what}: not found or the product is not installed on this site (HTTP 404)`, source };
  if (status === 429) return { status: "unavailable", reason: `${what}: rate limited by Atlassian (HTTP 429); try again shortly`, source };
  return { status: "error", reason: `${what}: unexpected HTTP ${status}`, source };
}

const DEV_QUERY_RICH = `query payoutline_devArtifacts($id: ID!) {
  jiraWorkItemDevelopmentArtifacts(id: $id, first: 25) {
    edges { node { __typename
      ... on ExternalPullRequest { id title url status lastUpdated }
      ... on ExternalCommit { id displayName url }
      ... on ExternalBuild { id displayName url state lastUpdated }
      ... on ExternalDeployment { id displayName url state lastUpdated }
      ... on ExternalBranch { id name url }
      ... on ExternalRepository { id name url }
    } }
  }
}`;

/** Fields verified in the published docs only; used when the richer query is rejected by schema validation. */
const DEV_QUERY_MINIMAL = `query payoutline_devArtifactsMinimal($id: ID!) {
  jiraWorkItemDevelopmentArtifacts(id: $id, first: 25) {
    edges { node { __typename
      ... on ExternalPullRequest { id title }
      ... on ExternalRepository { id name }
    } }
  }
}`;

const TYPE_MAP: Record<string, DevArtifact["type"]> = {
  ExternalPullRequest: "pull_request",
  ExternalCommit: "commit",
  ExternalBranch: "branch",
  ExternalBuild: "build",
  ExternalDeployment: "deployment",
  ExternalRepository: "repository",
  ExternalDesign: "design",
};

export class ForgeAtlassianClient implements AtlassianClient {
  readonly mode = "forge" as const;
  private site?: string;
  constructor(private readonly f: AtlassianFetcher) {}

  async siteUrl() {
    if (this.site) return this.site;
    try {
      const r = await this.f.jira("/rest/api/3/serverInfo");
      if (r.status === 200) this.site = s(obj(await r.json()).baseUrl);
    } catch {
      // Site URL is only used to build links; absence is shown as missing links, not an error.
    }
    return this.site;
  }

  private async issueUrl(key: string) {
    const base = await this.siteUrl();
    return base ? `${base}/browse/${key}` : `/browse/${key}`;
  }

  async searchUsers(query: string, max = 10): Promise<IntegrationResult<JiraUser[]>> {
    const q = query.trim().slice(0, 100);
    if (!q) return { status: "empty", reason: "Type a name or email to search", source: "jira" };
    try {
      const r = await this.f.jira(`/rest/api/3/user/search?query=${encodeURIComponent(q)}&maxResults=${Math.min(Math.max(max, 1), 20)}`);
      if (r.status !== 200) return failure(r.status, "jira", "Searching people");
      const data = arr(await r.json())
        .map(obj)
        .filter((u) => s(u.accountType) === "atlassian" && u.active !== false)
        .map((u) => ({ accountId: s(u.accountId) ?? "", displayName: s(u.displayName) ?? "" }))
        .filter((u) => u.accountId);
      return data.length ? { status: "ok", data, source: "jira" } : { status: "empty", reason: `Nobody you can see matches "${q}"`, source: "jira" };
    } catch (e) {
      return { status: "error", reason: `Searching people failed: ${(e as Error).message}`, source: "jira" };
    }
  }

  async getUsers(accountIds: string[]): Promise<IntegrationResult<JiraUser[]>> {
    const ids = [...new Set(accountIds)].filter((id) => ACCOUNT_ID_RE.test(id)).slice(0, 50);
    if (!ids.length) return { status: "empty", reason: "No accounts to look up", source: "jira" };
    try {
      const r = await this.f.jira(`/rest/api/3/user/bulk?maxResults=50&${ids.map((id) => `accountId=${encodeURIComponent(id)}`).join("&")}`);
      if (r.status !== 200) return failure(r.status, "jira", "Reading people");
      const data = arr(obj(await r.json()).values)
        .map(obj)
        .map((u) => ({ accountId: s(u.accountId) ?? "", displayName: s(u.displayName) ?? "" }))
        .filter((u) => u.accountId);
      return { status: "ok", data, source: "jira" };
    } catch (e) {
      return { status: "error", reason: `Reading people failed: ${(e as Error).message}`, source: "jira" };
    }
  }

  async listProjects(): Promise<IntegrationResult<JiraProject[]>> {
    try {
      const r = await this.f.jira("/rest/api/3/project/search?maxResults=50&orderBy=name");
      if (r.status !== 200) return failure(r.status, "jira", "Listing Jira projects");
      const values = arr(obj(await r.json()).values).map(obj);
      const data = values.map((v) => ({ key: s(v.key) ?? "", name: s(v.name) ?? "", id: s(v.id) ?? "" })).filter((p) => p.key);
      return data.length ? { status: "ok", data, source: "jira" } : { status: "empty", reason: "You can see no Jira projects on this site", source: "jira" };
    } catch (e) {
      return { status: "error", reason: `Listing Jira projects failed: ${(e as Error).message}`, source: "jira" };
    }
  }

  async getIssue(key: string): Promise<IntegrationResult<JiraIssueRef>> {
    if (!JIRA_KEY_RE.test(key)) return { status: "error", reason: `"${key}" is not a Jira issue key`, source: "jira" };
    try {
      const r = await this.f.jira(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status,assignee`);
      if (r.status !== 200) return failure(r.status, "jira", `Reading ${key}`);
      const j = obj(await r.json());
      const fields = obj(j.fields);
      return {
        status: "ok",
        source: "jira",
        data: {
          key: s(j.key) ?? key,
          id: s(j.id) ?? "",
          summary: s(fields.summary),
          status: s(obj(fields.status).name),
          assignee: s(obj(fields.assignee).displayName),
          url: await this.issueUrl(s(j.key) ?? key),
        },
      };
    } catch (e) {
      return { status: "error", reason: `Reading ${key} failed: ${(e as Error).message}`, source: "jira" };
    }
  }

  async createIssue(input: CreateIssueInput): Promise<IntegrationResult<JiraIssueRef>> {
    try {
      const r = await this.f.jira("/rest/api/3/issue", {
        method: "POST",
        body: {
          fields: {
            project: { key: input.projectKey },
            issuetype: { name: input.issueType },
            summary: input.summary.slice(0, 254),
            description: textToAdf(input.description),
            labels: input.labels ?? ["payoutline"],
          },
        },
      });
      if (r.status !== 201 && r.status !== 200) {
        if (r.status === 400) {
          const errs = obj(obj(await r.json()).errors);
          return {
            status: "error",
            reason: `Jira rejected the issue: ${
              Object.entries(errs)
                .map(([k, v]) => `${k}: ${String(v)}`)
                .join("; ") || "invalid fields"
            }`,
            source: "jira",
          };
        }
        return failure(r.status, "jira", "Creating the Jira issue");
      }
      const j = obj(await r.json());
      const key = s(j.key) ?? "";
      return { status: "ok", source: "jira", data: { key, id: s(j.id) ?? "", summary: input.summary, url: await this.issueUrl(key) } };
    } catch (e) {
      return { status: "error", reason: `Creating the Jira issue failed: ${(e as Error).message}`, source: "jira" };
    }
  }

  async searchIssues(jql: string, max = 20): Promise<IntegrationResult<JiraIssueRef[]>> {
    try {
      const r = await this.f.jira(`/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=summary,status,assignee&maxResults=${Math.min(50, Math.max(1, max))}`);
      if (r.status !== 200) return failure(r.status, "jira", "Searching Jira");
      const issues = arr(obj(await r.json()).issues).map(obj);
      const base = await this.siteUrl();
      const data = issues.map((i) => {
        const fields = obj(i.fields);
        const key = s(i.key) ?? "";
        return {
          key,
          id: s(i.id) ?? "",
          summary: s(fields.summary),
          status: s(obj(fields.status).name),
          assignee: s(obj(fields.assignee).displayName),
          url: base ? `${base}/browse/${key}` : `/browse/${key}`,
        };
      });
      return data.length ? { status: "ok", data, source: "jira" } : { status: "empty", reason: "No issues matched", source: "jira" };
    } catch (e) {
      return { status: "error", reason: `Searching Jira failed: ${(e as Error).message}`, source: "jira" };
    }
  }

  async devArtifacts(issueKey: string): Promise<IntegrationResult<DevArtifact[]>> {
    const source = "teamwork-graph";
    const issue = await this.getIssue(issueKey);
    if (issue.status !== "ok") return { status: issue.status, reason: issue.reason, source };
    const cloudId = this.f.cloudId();
    if (!cloudId) return { status: "not_configured", reason: "No cloud id in the invocation context; cannot build the work item ARI", source };
    const ari = `ari:cloud:jira:${cloudId}:issue/${issue.data.id}`;
    try {
      let body = await this.runTwg(DEV_QUERY_RICH, ari);
      let note: string | undefined;
      if (body.kind === "schema_error") {
        body = await this.runTwg(DEV_QUERY_MINIMAL, ari);
        note = "Teamwork Graph rejected optional fields; showing the fields the API guarantees.";
      }
      if (body.kind === "http") return failure(body.status, source, "Querying Teamwork Graph");
      if (body.kind === "schema_error" || body.kind === "graphql_error") {
        const msg = body.message;
        if (/scope|permission|unauthori[sz]ed|forbidden/i.test(msg)) return { status: "unauthorized", reason: `Teamwork Graph refused the query: ${msg}`, source };
        return { status: "error", reason: `Teamwork Graph error: ${msg}`, source };
      }
      if (body.kind !== "ok") return { status: "error", reason: "Unexpected Teamwork Graph response", source };
      const edges = arr(obj(obj(body.data).jiraWorkItemDevelopmentArtifacts).edges);
      const data: DevArtifact[] = edges.map((e) => {
        const n = obj(obj(e).node);
        const typename = s(n.__typename) ?? "";
        return {
          id: s(n.id) ?? "",
          type: TYPE_MAP[typename] ?? "other",
          title: s(n.title) ?? s(n.displayName) ?? s(n.name) ?? typename,
          url: s(n.url),
          state: s(n.status) ?? s(n.state),
          updatedAt: s(n.lastUpdated),
        };
      });
      if (data.length === 0) {
        return {
          status: "empty",
          reason: `No development artifacts returned for ${issueKey}. Teamwork Graph returns an empty result, not an error, when a read scope has not been granted, so this can also mean missing consent.`,
          source,
        };
      }
      return { status: "ok", data, source, note };
    } catch (e) {
      return { status: "error", reason: `Teamwork Graph request failed: ${(e as Error).message}`, source };
    }
  }

  private async runTwg(query: string, id: string): Promise<{ kind: "ok"; data: unknown } | { kind: "http"; status: number } | { kind: "schema_error" | "graphql_error"; message: string }> {
    const r = await this.f.teamworkGraph(query, { id });
    if (r.status !== 200) return { kind: "http", status: r.status };
    const j = obj(await r.json());
    const errors = arr(j.errors).map(obj);
    if (errors.length > 0) {
      const message = errors.map((e) => s(e.message) ?? "unknown").join("; ");
      const schema = errors.some((e) => /cannot query field|unknown field|validation/i.test(s(e.message) ?? "") || s(obj(e.extensions).classification) === "ValidationError");
      return { kind: schema ? "schema_error" : "graphql_error", message };
    }
    return { kind: "ok", data: j.data };
  }

  async searchRunbooks(query: string, max = 8): Promise<IntegrationResult<Runbook[]>> {
    const source = "confluence";
    const terms = query.replace(/["\\]/g, " ").trim().slice(0, 120);
    if (!terms) return { status: "empty", reason: "No search terms", source };
    const cql = `type = page AND text ~ "${terms}" ORDER BY lastmodified DESC`;
    try {
      const r = await this.f.confluence(`/wiki/rest/api/search?cql=${encodeURIComponent(cql)}&limit=${Math.min(25, Math.max(1, max))}`);
      if (r.status !== 200) return failure(r.status, source, "Searching Confluence");
      const j = obj(await r.json());
      const base = s(obj(j._links).base) ?? "";
      const data: Runbook[] = arr(j.results)
        .map(obj)
        .map((res) => {
          const c = obj(res.content);
          return {
            id: s(c.id) ?? s(res.id) ?? "",
            title: s(c.title) ?? s(res.title) ?? "Untitled",
            url: `${base}${s(obj(c._links).webui) ?? s(res.url) ?? ""}`,
            space: s(obj(res.resultGlobalContainer).title),
            excerpt: s(res.excerpt)
              ?.replace(/@@@(end)?hl@@@/g, "")
              .slice(0, 280),
            lastModified: s(res.lastModified),
          };
        })
        .filter((x) => x.id);
      return data.length ? { status: "ok", data, source } : { status: "empty", reason: `No Confluence pages you can see match "${terms}"`, source };
    } catch (e) {
      return { status: "error", reason: `Confluence search failed: ${(e as Error).message}`, source };
    }
  }
}
