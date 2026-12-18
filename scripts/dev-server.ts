/**
 * Local harness: serves the built UI and runs the same API handlers Forge
 * runs, in-process, against a SQLite database that uses the production SQL.
 * Atlassian calls answer "not_configured" (there is no site here).
 *
 *   bun run build && bun scripts/dev-server.ts [--port 4317] [--db .local/payoutline.db] [--seed] [--memory]
 *
 * Binds to 127.0.0.1 only. The local user is a workspace admin unless
 * PAYOUTLINE_ROLE=viewer|analyst is set.
 */
import { mkdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { invoke } from "../src/api/handlers";
import { NotConnectedAtlassianClient } from "../src/atlassian/client";
import type { ServiceContext } from "../src/services/context";
import { seedDemo } from "../src/services/demo";
import { MemorySecretStore } from "../src/services/settings";
import { MemoryRepository } from "../src/storage/memory";
import { createSqliteRepository } from "../src/storage/sqlite";

const arg = (name: string, d?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("port", "4317"));
const dbPath = arg("db", ".local/payoutline.db") ?? ".local/payoutline.db";
const useMemory = process.argv.includes("--memory");
if (!useMemory) mkdirSync(dirname(dbPath), { recursive: true });
const repo = useMemory ? new MemoryRepository() : createSqliteRepository(dbPath);
const secrets = new MemorySecretStore();
const role = process.env.PAYOUTLINE_ROLE;
const accountId = role ? `local-${role}` : "local-admin";

const ctx = (): ServiceContext => ({
  workspaceId: "local",
  accountId,
  repo,
  atlassian: new NotConnectedAtlassianClient(),
  now: () => new Date().toISOString(),
  isSiteAdmin: !role,
});

if (role) {
  const s = (await repo.getSettings("local")) ?? undefined;
  const { DEFAULT_SETTINGS } = await import("../src/services/context");
  await repo.saveSettings("local", { ...(s ?? DEFAULT_SETTINGS), roles: { ...(s?.roles ?? {}), [accountId]: role as "viewer" } });
}
if (process.argv.includes("--seed") && (await repo.listAllPayments("local")).length === 0) {
  const r = await seedDemo(ctx(), { skipRoleCheck: true });
  console.log(`seeded demo: ${r.summary.payments} payments, ${r.summary.findings} findings, ${r.summary.incidents} incidents`);
}

const dist = join(import.meta.dir, "..", "static", "app", "dist");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const name = decodeURIComponent(url.pathname.slice(5));
      let payload: unknown = {};
      try {
        payload = await req.json();
      } catch {
        return Response.json({ ok: false, error: { code: "invalid", message: "Body must be JSON" } }, { status: 400 });
      }
      const started = performance.now();
      const res = await invoke(name, payload, ctx(), { secrets });
      console.log(`${name} ${res.ok ? "ok" : res.error.code} ${Math.round(performance.now() - started)}ms`);
      return Response.json(res);
    }
    const rel = normalize(url.pathname === "/" ? "/index.html" : url.pathname);
    if (rel.includes("..")) return new Response("Not found", { status: 404 });
    const file = Bun.file(join(dist, rel));
    if (await file.exists()) return new Response(file);
    return new Response(Bun.file(join(dist, "index.html")));
  },
});
console.log(`PayoutLine local harness on http://${server.hostname}:${server.port} (${useMemory ? "memory" : dbPath}, ${accountId})`);
