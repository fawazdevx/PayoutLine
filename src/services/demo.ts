import { DEMO_FEE_SCHEDULES, generateDemo, SCENARIOS, toJsonl } from "../demo/generate";
import { audit, getSettings, requireRole, type ServiceContext } from "./context";
import { executeImport } from "./ingestion";
import { DEMO_CLOCK_KEY, rebuild } from "./pipeline";

/**
 * Loads the synthetic demo dataset through the normal import path. Every
 * record is flagged demo, the analysis clock is pinned to the dataset's own
 * time, and the UI badges all of it as demo data.
 */
export async function seedDemo(ctx: ServiceContext, opts: { skipRoleCheck?: boolean } = {}) {
  if (!opts.skipRoleCheck) await requireRole(ctx, "admin");
  const data = generateDemo();
  await ctx.repo.setMeta(ctx.workspaceId, DEMO_CLOCK_KEY, data.asOf);
  const settings = await getSettings(ctx);
  await ctx.repo.saveSettings(ctx.workspaceId, {
    ...settings,
    recon: { ...settings.recon, feeSchedules: { ...DEMO_FEE_SCHEDULES, ...settings.recon.feeSchedules } },
  });
  // Seeding is an admin action; the imports below inherit it.
  const seedCtx: ServiceContext = { ...ctx, isSiteAdmin: true };
  const runImport = (fileName: string, content: string, kind: "provider_events" | "ledger" | "engineering", sourceName: string) =>
    executeImport(seedCtx, { fileName, content, kind, sourceName, demo: true }, { rebuild: false });
  const ev = await runImport("demo-provider-events.jsonl", toJsonl(data.events), "provider_events", "Demo · provider webhooks");
  const led = await runImport("demo-ledger.jsonl", toJsonl(data.ledger), "ledger", "Demo · internal ledger");
  const chg = await runImport("demo-engineering.jsonl", toJsonl(data.changes), "engineering", "Demo · engineering changes");
  const summary = await rebuild(ctx, { reason: "demo seed", triggeredBy: ctx.accountId });
  await audit(ctx, "demo.seeded", "workspace", ctx.workspaceId, { events: ev.job.imported, ledger: led.job.imported, changes: chg.job.imported, asOf: data.asOf });
  return { summary, imported: { events: ev.job.imported, ledger: led.job.imported, changes: chg.job.imported }, scenarios: SCENARIOS };
}

/** Removes demo records only; real imported data is untouched. */
export async function resetDemo(ctx: ServiceContext, opts: { reseed: boolean }) {
  await requireRole(ctx, "admin");
  const removed = await ctx.repo.deleteDemoData(ctx.workspaceId);
  await ctx.repo.setMeta(ctx.workspaceId, DEMO_CLOCK_KEY, "");
  await audit(ctx, "demo.reset", "workspace", ctx.workspaceId, { removed, reseed: opts.reseed });
  if (opts.reseed) return { removed, ...(await seedDemo(ctx)) };
  return { removed, summary: await rebuild(ctx, { reason: "demo reset", triggeredBy: ctx.accountId }) };
}
