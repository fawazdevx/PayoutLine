import type { AtlassianClient } from "../atlassian/client";
import { randomId } from "../domain/ids";
import { DEFAULT_RECON_CONFIG, type Role, type WorkspaceSettings } from "../domain/types";
import type { Repository } from "../storage/repository";

/**
 * Everything a use case needs. `accountId` and `workspaceId` come from the
 * Forge invocation context, never from a request payload.
 */
export interface ServiceContext {
  workspaceId: string;
  accountId: string;
  repo: Repository;
  atlassian: AtlassianClient;
  now: () => string;
  /** Whether this caller is a site/product admin (from the platform), used to bootstrap roles. */
  isSiteAdmin?: boolean;
}

export class ServiceError extends Error {
  constructor(
    public readonly code: "forbidden" | "not_found" | "invalid" | "conflict" | "unavailable",
    message: string,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

export const DEFAULT_SETTINGS: WorkspaceSettings = {
  recon: DEFAULT_RECON_CONFIG,
  roles: {},
  // Least privilege: everyone on the site can read; an admin grants analyst or admin by name.
  defaultRole: "viewer",
  retentionDays: 395,
  maskCustomerData: true,
};

export async function getSettings(ctx: ServiceContext): Promise<WorkspaceSettings> {
  const s = await ctx.repo.getSettings(ctx.workspaceId);
  return s ? { ...DEFAULT_SETTINGS, ...s, recon: { ...DEFAULT_RECON_CONFIG, ...s.recon } } : DEFAULT_SETTINGS;
}

const RANK: Record<Role, number> = { viewer: 0, analyst: 1, admin: 2 };

export async function roleOf(ctx: ServiceContext): Promise<Role> {
  const s = await getSettings(ctx);
  // Jira administrators are always PayoutLine admins, so the workspace can never be locked out.
  if (ctx.isSiteAdmin) return "admin";
  const explicit = s.roles[ctx.accountId];
  if (explicit) return explicit;
  return s.defaultRole;
}

export async function requireRole(ctx: ServiceContext, needed: Role): Promise<void> {
  const r = await roleOf(ctx);
  if (RANK[r] < RANK[needed]) throw new ServiceError("forbidden", `This action needs the ${needed} role; you have ${r}`);
}

export async function audit(ctx: ServiceContext, action: string, targetType: string, targetId: string, detail: Record<string, unknown> = {}): Promise<void> {
  await ctx.repo.appendAudit({
    id: randomId("aud"),
    workspaceId: ctx.workspaceId,
    actor: ctx.accountId,
    action,
    targetType,
    targetId,
    at: ctx.now(),
    detail,
  });
}

/** Every finding matching a query, paged through so counts and totals are never cut at one page. */
export async function allFindings(ctx: ServiceContext, q: Omit<import("../storage/repository").FindingQuery, "limit" | "offset"> = {}) {
  const out: import("../domain/types").ReconciliationFinding[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = await ctx.repo.queryFindings(ctx.workspaceId, { ...q, limit: 500, offset });
    out.push(...page.items);
    if (page.items.length < 500 || out.length >= page.total) return out;
  }
}
