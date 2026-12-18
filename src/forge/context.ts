import api, { route } from "@forge/api";
import kvs from "@forge/kvs";
import { ForgeAtlassianClient } from "../atlassian/forge";
import { forgeFetcher } from "../atlassian/forgeFetcher";
import type { ServiceContext } from "../services/context";
import type { SecretStore } from "../services/settings";
import { ensureMigrated, forgeSqlExecutor } from "../storage/forgeSql";
import { SqlRepository } from "../storage/sql";

/** Shape of the Forge invocation context fields PayoutLine reads. */
export interface ForgeInvocationContext {
  accountId?: string;
  cloudId?: string;
  installContext?: string;
  workspaceId?: string;
}

const repo = new SqlRepository(forgeSqlExecutor, "mysql");

export const forgeSecrets: SecretStore = {
  async get(ws) {
    return kvs.getSecret<string>(`webhook-secret:${ws}`);
  },
  async set(ws, secret) {
    await kvs.setSecret(`webhook-secret:${ws}`, secret);
  },
};

const adminCache = new Map<string, { at: number; admin: boolean }>();

/** Jira global ADMINISTER permission, asked as the user (cached briefly per warm runtime). */
async function isJiraAdmin(workspaceId: string, accountId: string): Promise<boolean> {
  // Keyed by site too: one account can be an admin on one site and not another, and a warm runtime may serve several.
  const key = `${workspaceId}|${accountId}`;
  const hit = adminCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.admin;
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: "application/json" } });
    const body = (await res.json()) as { permissions?: { ADMINISTER?: { havePermission?: boolean } } };
    const admin = res.status === 200 && body.permissions?.ADMINISTER?.havePermission === true;
    adminCache.set(key, { at: Date.now(), admin });
    return admin;
  } catch {
    return false;
  }
}

/**
 * One workspace per Atlassian site, derived identically for resolvers, Rovo
 * actions and web triggers (which expose the site under different fields).
 */
export function workspaceOf(c: ForgeInvocationContext): string {
  const fromInstall = c.installContext?.match(/site\/([0-9a-f-]{8,})/i)?.[1];
  const site = c.cloudId ?? fromInstall;
  if (!site) throw new Error("Missing installation context");
  return `site:${site.toLowerCase()}`;
}

/**
 * Builds the service context from the platform's invocation context. The
 * workspace is the installation; the caller is the platform's accountId.
 * Nothing here is taken from the request payload.
 */
export async function contextFrom(c: ForgeInvocationContext, opts: { asUser: boolean }): Promise<ServiceContext> {
  const workspaceId = workspaceOf(c);
  await ensureMigrated(workspaceId);
  const accountId = opts.asUser ? c.accountId : "system:webtrigger";
  if (!accountId) throw new Error("Missing user context");
  return {
    workspaceId,
    accountId,
    repo,
    atlassian: new ForgeAtlassianClient(forgeFetcher(c.cloudId)),
    now: () => new Date().toISOString(),
    isSiteAdmin: opts.asUser ? await isJiraAdmin(workspaceId, accountId) : false,
  };
}
