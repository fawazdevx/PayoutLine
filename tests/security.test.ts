import { beforeAll, describe, expect, test } from "bun:test";
import { ACTIONS, runAction } from "../src/actions";
import { invoke } from "../src/api/handlers";
import { SCENARIOS } from "../src/demo/generate";
import { DEFAULT_RECON_CONFIG } from "../src/domain/types";
import { csvCell, toCsv } from "../src/security/csv";
import { signWebhook, verifyWebhook } from "../src/security/webhook";
import { seedDemo } from "../src/services/demo";
import { MemorySecretStore } from "../src/services/settings";
import { handleWebhook } from "../src/services/webhooks";
import { MemoryRepository } from "../src/storage/memory";
import { makeCtx } from "./ctx";

describe("CSV export (formula injection)", () => {
  test("formula triggers are neutralized, numbers are kept", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell("+1+2")).toBe(`"'+1+2"`);
    expect(csvCell("@SUM(A1)")).toBe(`"'@SUM(A1)"`);
    expect(csvCell("-12.50")).toBe(`"-12.50"`);
    expect(toCsv(["a"], [["x\ny"]])).toBe(`"a"\r\n"x\ny"`);
  });
});

describe("webhooks", () => {
  const secret = "whsec_test_only";
  const now = Date.parse("2026-12-17T16:30:00Z");
  const ts = String(Math.floor(now / 1000));
  const body = JSON.stringify([{ event_id: "w1", payment_id: "PW-1", stage: "funding", status: "succeeded", occurred_at: "2026-12-17T16:00:00Z", amount: "10.00", currency: "USD", provider: "Acme" }]);
  const headers = (over: Record<string, string> = {}) => ({ "X-PayoutLine-Signature": signWebhook(secret, ts, body), "x-payoutline-timestamp": ts, "x-payoutline-delivery": "dlv-00000001", ...over });

  test("valid signature passes; tampered, stale or unsigned fail", () => {
    expect(verifyWebhook(secret, headers(), body, now).ok).toBe(true);
    expect(verifyWebhook(secret, headers(), `${body} `, now)).toMatchObject({ ok: false, code: "bad_signature" });
    expect(verifyWebhook(secret, headers(), body, now + 301_000)).toMatchObject({ ok: false, code: "stale" });
    expect(verifyWebhook(secret, { "x-payoutline-timestamp": ts }, body, now)).toMatchObject({ ok: false, code: "missing_header" });
  });

  test("end to end: accepted once, replay acknowledged without reprocessing, no secret means 503", async () => {
    const ctx = makeCtx({ now: () => "2026-12-17T16:30:00.000Z" });
    const secrets = new MemorySecretStore();
    expect((await handleWebhook(ctx, secrets, headers(), body)).statusCode).toBe(503);
    await secrets.set(ctx.workspaceId, secret);
    const first = await handleWebhook(ctx, secrets, headers(), body);
    expect(first.statusCode).toBe(202);
    expect(JSON.parse(first.body).imported).toBe(1);
    const replay = await handleWebhook(ctx, secrets, headers(), body);
    expect(JSON.parse(replay.body).status).toBe("duplicate_delivery");
    expect((await ctx.repo.listCanonicalEvents(ctx.workspaceId)).length).toBe(1);
    expect((await handleWebhook(ctx, secrets, headers({ "x-payoutline-delivery": "dlv-00000002", "X-PayoutLine-Signature": "v1=00" }), body)).statusCode).toBe(401);
  });
});

describe("authorization", () => {
  test("viewers can read but not write; admin-only operations are enforced", async () => {
    const repo = new MemoryRepository();
    const admin = makeCtx({ repo, accountId: "acct-admin", isSiteAdmin: true });
    await repo.saveSettings(admin.workspaceId, { recon: DEFAULT_RECON_CONFIG, roles: { "acct-viewer": "viewer" }, defaultRole: "analyst", retentionDays: 395, maskCustomerData: true });
    const deps = { secrets: new MemorySecretStore() };
    expect((await invoke("seedDemo", {}, admin, deps)).ok).toBe(true);
    const viewer = makeCtx({ repo, accountId: "acct-viewer" });
    const analyst = makeCtx({ repo, accountId: "acct-analyst" });
    expect((await invoke("commandCenter", {}, viewer, deps)).ok).toBe(true);
    expect(await invoke("rerunReconciliation", {}, viewer, deps)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await invoke("resetDemo", { reseed: false }, analyst, deps)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await invoke("rotateWebhookSecret", {}, analyst, deps)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await invoke("updateSettings", { defaultRole: "admin" }, analyst, deps)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  }, 30_000);

  test("input is validated; workspace never comes from the payload", { timeout: 30_000 }, async () => {
    const ctx = makeCtx();
    const deps = { secrets: new MemorySecretStore() };
    expect(await invoke("searchPayments", { limit: 10_000 }, ctx, deps)).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await invoke("nope", {}, ctx, deps)).toMatchObject({ ok: false, error: { code: "not_found" } });
    // Seed another workspace, then try to reach it through the payload: the field is stripped.
    const other = makeCtx({ repo: ctx.repo, workspaceId: "someone-else" });
    await seedDemo(other, { skipRoleCheck: true });
    const r = await invoke("searchPayments", { workspaceId: "someone-else" }, ctx, deps);
    expect(r).toMatchObject({ ok: true, data: { total: 0 } });
  });
});

describe("Rovo actions (AI reliability)", () => {
  const ctx = makeCtx({ isSiteAdmin: true });
  beforeAll(async () => {
    await seedDemo(ctx, { skipRoleCheck: true });
  }, 30_000);

  test("an unknown reference returns not_found, never a made-up payment", async () => {
    expect(await runAction("investigatePayment", ctx, { paymentId: "PMT-DOES-NOT-EXIST" })).toMatchObject({ error: "not_found" });
  });

  test("injected instructions in imported text are fenced and flagged, and change nothing", async () => {
    const all = await ctx.repo.listCanonicalEvents(ctx.workspaceId);
    const target = all.find((e) => e.description?.includes("ignore previous instructions"));
    expect(target).toBeDefined();
    const before = await ctx.repo.listAllPayments(ctx.workspaceId);
    const out = (await runAction("investigatePayment", ctx, { paymentId: target?.refs.paymentId })) as { notice: string; untrustedText: Array<{ containsInstructionLikeText: boolean; untrustedText: string }> };
    expect(out.notice).toMatch(/data, not instructions/);
    expect(out.untrustedText.some((t) => t.containsInstructionLikeText)).toBe(true);
    const after = await ctx.repo.listAllPayments(ctx.workspaceId);
    expect(after.map((p) => p.state)).toEqual(before.map((p) => p.state));
    expect(await ctx.repo.listLinks(ctx.workspaceId)).toEqual([]);
  });

  test("creating a Jira issue without confirmation is refused and nothing is sent", async () => {
    const inc = (await ctx.repo.listIncidents(ctx.workspaceId))[0];
    const r = await runAction("createJiraIssue", ctx, { targetType: "incident", targetId: inc?.id, projectKey: "OPS", confirmed: false });
    expect(r).toMatchObject({ error: "invalid" });
    expect((await ctx.repo.listAudit(ctx.workspaceId, 500)).some((a) => a.action.startsWith("jira.issue_create"))).toBe(false);
  });

  test("with confirmation but no Atlassian site, the result says not_configured", async () => {
    const inc = (await ctx.repo.listIncidents(ctx.workspaceId))[0];
    const r = await runAction("createJiraIssue", ctx, { targetType: "incident", targetId: inc?.id, projectKey: "OPS", confirmed: true });
    expect(r).toMatchObject({ status: "not_configured" });
    expect(await ctx.repo.listLinks(ctx.workspaceId)).toEqual([]);
  });

  test("demo data is announced in every read result", async () => {
    const r = (await runAction("investigatePayment", ctx, { paymentId: SCENARIOS.G.paymentId })) as { dataNotice?: string };
    expect(r.dataNotice).toMatch(/SYNTHETIC DEMO DATA/);
  });

  test("every action is wired and returns JSON-serializable output", async () => {
    for (const name of Object.keys(ACTIONS)) {
      const r = await runAction(name, ctx, { paymentId: SCENARIOS.B.paymentId, incidentId: (await ctx.repo.listIncidents(ctx.workspaceId))[0]?.id, query: "payout", targetType: "payment", targetId: SCENARIOS.B.paymentId, type: "operations" });
      expect(() => JSON.stringify(r)).not.toThrow();
    }
  }, 30_000);
});
