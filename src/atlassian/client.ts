/**
 * Atlassian integrations behind one interface. Every call returns an
 * IntegrationResult: data only on a successful call, otherwise the state and
 * its reason. Nothing here ever invents a record.
 */

export type IntegrationStatus = "ok" | "empty" | "unauthorized" | "unavailable" | "not_configured" | "error";

export type IntegrationResult<T> = { status: "ok"; data: T; source: string; note?: string } | { status: Exclude<IntegrationStatus, "ok">; reason: string; source: string };

export interface JiraIssueRef {
  key: string;
  id: string;
  summary?: string;
  status?: string;
  url: string;
  assignee?: string;
}

export interface JiraUser {
  accountId: string;
  displayName: string;
}

/** An Atlassian account id: opaque, 1–128 chars of letters, digits, colon, dash and underscore. */
export const ACCOUNT_ID_RE = /^[A-Za-z0-9:_-]{1,128}$/;

export interface JiraProject {
  key: string;
  name: string;
  id: string;
}

export interface DevArtifact {
  id: string;
  type: "pull_request" | "commit" | "branch" | "build" | "deployment" | "repository" | "design" | "other";
  title: string;
  url?: string;
  state?: string;
  updatedAt?: string;
}

export interface Runbook {
  id: string;
  title: string;
  url: string;
  space?: string;
  excerpt?: string;
  lastModified?: string;
}

export interface CreateIssueInput {
  projectKey: string;
  issueType: string;
  summary: string;
  /** Plain text; converted to ADF. */
  description: string;
  labels?: string[];
}

export interface AtlassianClient {
  readonly mode: "forge" | "local";
  siteUrl(): Promise<string | undefined>;
  listProjects(): Promise<IntegrationResult<JiraProject[]>>;
  getIssue(key: string): Promise<IntegrationResult<JiraIssueRef>>;
  createIssue(input: CreateIssueInput): Promise<IntegrationResult<JiraIssueRef>>;
  searchIssues(jql: string, max?: number): Promise<IntegrationResult<JiraIssueRef[]>>;
  /** Development artifacts linked to a Jira issue, from Teamwork Graph. */
  devArtifacts(issueKey: string): Promise<IntegrationResult<DevArtifact[]>>;
  /** Confluence pages matching the query (CQL text search), as the user. */
  searchRunbooks(query: string, max?: number): Promise<IntegrationResult<Runbook[]>>;
  /** Active people on the site matching a name or email, as the user (Jira user search). */
  searchUsers(query: string, max?: number): Promise<IntegrationResult<JiraUser[]>>;
  /** Display names for known account ids, as the user. */
  getUsers(accountIds: string[]): Promise<IntegrationResult<JiraUser[]>>;
}

/** Used outside Forge (local harness, tests): every call says so instead of pretending. */
export class NotConnectedAtlassianClient implements AtlassianClient {
  readonly mode = "local" as const;
  private readonly reason = "Running outside an Atlassian site (local harness). Install the Forge app on a site to connect Jira, Confluence and Teamwork Graph.";
  async searchUsers(_query: string, _max?: number): Promise<IntegrationResult<JiraUser[]>> {
    return { status: "not_configured", reason: this.reason, source: "jira" };
  }
  async getUsers(_accountIds: string[]): Promise<IntegrationResult<JiraUser[]>> {
    return { status: "not_configured", reason: this.reason, source: "jira" };
  }
  async siteUrl() {
    return undefined;
  }
  async listProjects(): Promise<IntegrationResult<JiraProject[]>> {
    return { status: "not_configured", reason: this.reason, source: "jira" };
  }
  async getIssue(): Promise<IntegrationResult<JiraIssueRef>> {
    return { status: "not_configured", reason: this.reason, source: "jira" };
  }
  async createIssue(): Promise<IntegrationResult<JiraIssueRef>> {
    return { status: "not_configured", reason: this.reason, source: "jira" };
  }
  async searchIssues(): Promise<IntegrationResult<JiraIssueRef[]>> {
    return { status: "not_configured", reason: this.reason, source: "jira" };
  }
  async devArtifacts(): Promise<IntegrationResult<DevArtifact[]>> {
    return { status: "not_configured", reason: this.reason, source: "teamwork-graph" };
  }
  async searchRunbooks(): Promise<IntegrationResult<Runbook[]>> {
    return { status: "not_configured", reason: this.reason, source: "confluence" };
  }
}

/** Plain text → minimal Atlassian Document Format. */
export function textToAdf(text: string): unknown {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return {
    type: "doc",
    version: 1,
    content: paragraphs.map((p) => ({
      type: "paragraph",
      content: p.split("\n").flatMap((line, i) => [...(i > 0 ? [{ type: "hardBreak" }] : []), ...(line ? [{ type: "text", text: line }] : [])]),
    })),
  };
}

export const JIRA_KEY_RE = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/;
