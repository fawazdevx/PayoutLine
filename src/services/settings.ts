import { randomBytes } from "node:crypto";
import { DEFAULT_RECON_CONFIG, type ReconciliationConfig, type Role, RULE_IDS, type WorkspaceSettings } from "../domain/types";
import { runReconciliation } from "../engine/reconciliation";
import { audit, getSettings, requireRole, roleOf, type ServiceContext, ServiceError } from "./context";
import { analysisClock, rebuild } from "./pipeline";

/** Where the webhook signing secret lives (Forge: the KVS secret store; tests: memory). */
export interface SecretStore {
  get(ws: string): Promise<string | undefined>;
  set(ws: string, secret: string): Promise<void>;
}

export class MemorySecretStore implements SecretStore {
  private m = new Map<string, string>();
  async get(ws: string) {
    return this.m.get(ws);
  }
  async set(ws: string, s: string) {
    this.m.set(ws, s);
  }
}

export async function viewSettings(ctx: ServiceContext, secrets?: SecretStore) {
  const [s, role] = await Promise.all([getSettings(ctx), roleOf(ctx)]);
  return {
    settings: role === "admin" ? s : { ...s, roles: {} },
    role,
    accountId: ctx.accountId,
    webhookSecretConfigured: secrets ? !!(await secrets.get(ctx.workspaceId)) : false,
    defaults: DEFAULT_RECON_CONFIG,
  };
}

function validateRecon(c: Partial<ReconciliationConfig>): ReconciliationConfig {
  const merged = { ...DEFAULT_RECON_CONFIG, ...c };
  const int = (v: number, lo: number, hi: number, name: string) => {
    if (!Number.isInteger(v) || v < lo || v > hi) throw new ServiceError("invalid", `${name} must be a whole number between ${lo} and ${hi}`);
  };
  int(merged.fxToleranceBps, 0, 10000, "FX tolerance (bps)");
  int(merged.feeToleranceMinor, 0, 1_000_000_000, "Fee tolerance (minor units)");
  int(merged.staleAfterMinutes, 1, 60 * 24 * 30, "Stale after (minutes)");
  int(merged.confirmationWindowMinutes, 1, 60 * 24 * 30, "Confirmation window (minutes)");
  int(merged.duplicateWindowMinutes, 0, 60 * 24, "Duplicate window (minutes)");
  for (const r of merged.disabledRules) if (!RULE_IDS.includes(r)) throw new ServiceError("invalid", `Unknown rule ${r}`);
  for (const [prov, f] of Object.entries(merged.feeSchedules)) {
    int(f.bps, 0, 10000, `Fee bps for ${prov}`);
    int(f.fixedMinor, 0, 1_000_000_000, `Fixed fee for ${prov}`);
  }
  return merged;
}

export async function updateSettings(
  ctx: ServiceContext,
  patch: { recon?: Partial<ReconciliationConfig>; defaultRole?: Role; maskCustomerData?: boolean; retentionDays?: number; roles?: Record<string, Role> },
) {
  await requireRole(ctx, "admin");
  const current = await getSettings(ctx);
  const next: WorkspaceSettings = {
    ...current,
    recon: patch.recon ? validateRecon({ ...current.recon, ...patch.recon }) : current.recon,
    defaultRole: patch.defaultRole ?? current.defaultRole,
    maskCustomerData: patch.maskCustomerData ?? current.maskCustomerData,
    retentionDays: patch.retentionDays ?? current.retentionDays,
    roles: patch.roles ?? current.roles,
  };
  if (!["viewer", "analyst", "admin"].includes(next.defaultRole)) throw new ServiceError("invalid", "Unknown role");
  if (!Number.isInteger(next.retentionDays) || next.retentionDays < 30 || next.retentionDays > 3650) throw new ServiceError("invalid", "Retention must be 30–3650 days");
  // Never let an admin remove the last admin path: they keep admin explicitly.
  if (next.roles[ctx.accountId] && next.roles[ctx.accountId] !== "admin" && !ctx.isSiteAdmin) throw new ServiceError("invalid", "You cannot remove your own admin role");
  await ctx.repo.saveSettings(ctx.workspaceId, next);
  // Record what changed from what, so a role grant or a loosened tolerance is traceable.
  const changes = (Object.keys(patch) as Array<keyof WorkspaceSettings>)
    .filter((k) => JSON.stringify(current[k]) !== JSON.stringify(next[k]))
    .map((k) => ({ field: k, before: current[k], after: next[k] }));
  await audit(ctx, "settings.updated", "workspace", ctx.workspaceId, { changed: Object.keys(patch), changes });
  const summary = patch.recon ? await rebuild(ctx, { reason: "settings changed", triggeredBy: ctx.accountId }) : undefined;
  return { settings: next, rebuild: summary };
}

/** Re-runs reconciliation over stored payments (no re-reconstruction), recording who asked. */
export async function rerunReconciliation(ctx: ServiceContext) {
  await requireRole(ctx, "analyst");
  const settings = await getSettings(ctx);
  const { asOf } = await analysisClock(ctx);
  const [payments, ledger] = await Promise.all([ctx.repo.listAllPayments(ctx.workspaceId), ctx.repo.listLedgerEntries(ctx.workspaceId)]);
  const { run, findings } = runReconciliation({ workspaceId: ctx.workspaceId, payments, ledger, config: settings.recon, asOf, now: ctx.now(), triggeredBy: ctx.accountId });
  await ctx.repo.saveReconciliation(ctx.workspaceId, run, findings);
  await audit(ctx, "reconciliation.run", "reconciliation_run", run.id, { findings: findings.length });
  return run;
}

/** Generates a new webhook signing secret. It is returned once and never shown again. */
export async function rotateWebhookSecret(ctx: ServiceContext, secrets: SecretStore) {
  await requireRole(ctx, "admin");
  const secret = `whsec_${randomBytes(32).toString("base64url")}`;
  await secrets.set(ctx.workspaceId, secret);
  await audit(ctx, "webhook.secret_rotated", "workspace", ctx.workspaceId, {});
  return { secret, shownOnce: true };
}
