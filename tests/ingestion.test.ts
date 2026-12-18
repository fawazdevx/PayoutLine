import { describe, expect, test } from "bun:test";
import { parseFile } from "../src/ingestion/parse";
import { executeImport, previewImport } from "../src/services/ingestion";
import { makeCtx } from "./ctx";

const CSV = [
  "event_id,payment_id,stage,status,occurred_at,amount,currency,provider,description",
  'e1,P-1,funding,succeeded,2026-12-17T10:00:00Z,100.00,USD,Acme,"Invoice, ""quoted"" and comma"',
  "e2,P-1,authorization,succeeded,2026-12-17T10:00:05+01:00,100.00,USD,Acme,",
  "e3,P-1,payout_instruction,pending,2026-12-17 10:01:00,100.00,USD,Acme,",
  "e4,P-1,funding,succeeded,2026-12-17T10:00:00Z,1.005,USD,Acme,",
  'e5,P-1,funding,succeeded,2026-12-17T10:00:00Z,12.00,USD,Acme,=HYPERLINK("http://x")',
].join("\n");

describe("file parsing", () => {
  test("RFC 4180 quoting, BOM and CRLF", () => {
    const r = parseFile("x.csv", `\uFEFF${CSV.replace(/\n/g, "\r\n")}`);
    expect(r.rows[0]?.values.description).toBe('Invoice, "quoted" and comma');
    expect(r.columns[0]).toBe("event_id");
  });
  test("JSON array and JSONL", () => {
    expect(parseFile("x.json", JSON.stringify([{ a: 1, b: { c: 2 } }])).rows[0]?.values["b.c"]).toBe("2"); // numbers keep their exact source text
    expect(parseFile("x.jsonl", '{"a":1}\n{"a":2}\n').rows.length).toBe(2);
  });
  test("binary and oversized content are rejected", () => {
    expect(() => parseFile("x.csv", "a,b\n\u0000\u0001\u0002")).toThrow();
    expect(() => parseFile("x.csv", "a\n".repeat(3_000_000))).toThrow();
  });
});

describe("import pipeline", () => {
  test("preview writes nothing and reports row-level errors", async () => {
    const ctx = makeCtx();
    const p = await previewImport(ctx, { fileName: "events.csv", content: CSV, kind: "provider_events" });
    // The formula-like row is kept (it is data) and flagged with a warning.
    expect(p.valid).toBe(3);
    expect(p.rejected).toBe(2);
    const codes = p.errors.map((e) => e.code);
    expect(codes).toContain("invalid_timestamp");
    expect(codes).toContain("invalid_amount");
    expect(p.errors.find((e) => e.level === "warning")?.field).toBe("description");
    expect(await ctx.repo.listCanonicalEvents(ctx.workspaceId)).toEqual([]);
  });

  test("import is idempotent and keeps raw rows", async () => {
    const ctx = makeCtx();
    const first = await executeImport(ctx, { fileName: "events.csv", content: CSV, kind: "provider_events", sourceName: "Acme" });
    const second = await executeImport(ctx, { fileName: "events.csv", content: CSV, kind: "provider_events", sourceName: "Acme" });
    expect(first.job.imported).toBe(3);
    expect(second.job.imported).toBe(0);
    expect(second.job.duplicates).toBe(3);
    expect((await ctx.repo.listCanonicalEvents(ctx.workspaceId)).length).toBe(3);
    const raws = await ctx.repo.listRawEventsByJob(ctx.workspaceId, first.job.id);
    expect(raws.length).toBe(5);
    expect(raws.filter((r) => !r.accepted).length).toBe(2);
  });

  test("a +01:00 offset is normalized to UTC", async () => {
    const ctx = makeCtx();
    await executeImport(ctx, { fileName: "events.csv", content: CSV, kind: "provider_events", sourceName: "Acme" });
    const auth = (await ctx.repo.listCanonicalEvents(ctx.workspaceId)).find((e) => e.stage === "authorization");
    expect(auth?.occurredAt).toBe("2026-12-17T09:00:05.000Z");
  });

  test("viewers cannot import", async () => {
    const ctx = makeCtx();
    await ctx.repo.saveSettings(ctx.workspaceId, { recon: (await import("../src/domain/types")).DEFAULT_RECON_CONFIG, roles: {}, defaultRole: "viewer", retentionDays: 395, maskCustomerData: true });
    await expect(executeImport(ctx, { fileName: "e.csv", content: CSV, kind: "provider_events", sourceName: "x" })).rejects.toThrow(/analyst/);
  });
});
