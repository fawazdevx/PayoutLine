import { deterministicId, randomId, sha256 } from "../domain/ids";
import type { CanonicalEvent, DataSource, EngineeringChange, ImportJob, LedgerEntry, RawEvent, RowError } from "../domain/types";
import { CANONICAL_FIELDS, type FieldMapping, missingRequired, suggestMapping } from "../ingestion/mapping";
import { NORMALIZATION_VERSION, type NormalizeResult, normalizeEngineeringChange, normalizeLedgerEntry, normalizeProviderEvent } from "../ingestion/normalize";
import { type ParsedRow, ParseError, parseFile } from "../ingestion/parse";
import { audit, requireRole, type ServiceContext, ServiceError } from "./context";
import { rebuild } from "./pipeline";

export interface ImportRequest {
  fileName: string;
  content: string;
  kind: DataSource["kind"];
  sourceName: string;
  mapping?: Omit<FieldMapping, "kind">;
  demo?: boolean;
}

type AnyRecord = CanonicalEvent | LedgerEntry | EngineeringChange;

function normalizeRow(
  kind: DataSource["kind"],
  row: ParsedRow,
  mapping: FieldMapping,
  ctx: { workspaceId: string; sourceName: string; rawEventId: string; rawSha256: string; ingestedAt: string; demo: boolean },
): NormalizeResult<AnyRecord> {
  if (kind === "ledger") return normalizeLedgerEntry(row.row, row.values, mapping, ctx);
  if (kind === "engineering") return normalizeEngineeringChange(row.row, row.values, mapping, ctx);
  return normalizeProviderEvent(row.row, row.values, mapping, ctx);
}

function rawIdFor(ws: string, sourceId: string, payload: string): string {
  return deterministicId("raw", ws, sourceId, sha256(payload));
}

function sourceIdFor(ws: string, name: string, kind: DataSource["kind"]): string {
  return deterministicId("src", ws, kind, name.trim().toLowerCase());
}

function parseOrThrow(fileName: string, content: string) {
  try {
    return parseFile(fileName, content);
  } catch (e) {
    if (e instanceof ParseError) throw new ServiceError("invalid", e.message);
    throw e;
  }
}

/** Parses, maps and validates a file without writing anything. */
export async function previewImport(ctx: ServiceContext, req: Omit<ImportRequest, "sourceName"> & { sourceName?: string }) {
  const parsed = parseOrThrow(req.fileName, req.content);
  const mapping: FieldMapping = req.mapping ? { ...req.mapping, kind: req.kind } : suggestMapping(req.kind, parsed.columns);
  const missing = missingRequired(mapping);
  const sourceName = req.sourceName?.trim() || req.fileName;
  const sourceId = sourceIdFor(ctx.workspaceId, sourceName, req.kind);
  const now = ctx.now();
  const results = parsed.rows.map((row) => {
    const rawId = rawIdFor(ctx.workspaceId, sourceId, row.raw);
    return {
      row: row.row,
      res: missing.length ? undefined : normalizeRow(req.kind, row, mapping, { workspaceId: ctx.workspaceId, sourceName, rawEventId: rawId, rawSha256: sha256(row.raw), ingestedAt: now, demo: false }),
    };
  });
  const okIds = results.flatMap((r) => (r.res?.ok ? [r.res.value.id] : []));
  const existing = await existingIds(ctx, req.kind, okIds);
  const seen = new Set<string>();
  let duplicates = 0;
  for (const id of okIds) {
    if (existing.has(id) || seen.has(id)) duplicates++;
    seen.add(id);
  }
  const errors: RowError[] = [...parsed.errors.map((e) => ({ ...e, level: "error" as const })), ...results.flatMap((r) => (r.res && !r.res.ok ? r.res.errors : r.res?.ok ? r.res.warnings : []))];
  return {
    format: parsed.format,
    columns: parsed.columns,
    totalRows: parsed.rows.length + parsed.errors.length,
    canonicalFields: CANONICAL_FIELDS[req.kind],
    mapping,
    missingRequired: missing,
    valid: results.filter((r) => r.res?.ok).length,
    rejected: results.filter((r) => r.res && !r.res.ok).length + parsed.errors.length,
    duplicates,
    errors: errors.slice(0, 200),
    errorCount: errors.length,
    sample: results.slice(0, 15).map((r) => ({
      row: r.row,
      ok: r.res?.ok ?? false,
      record: r.res?.ok ? r.res.value : undefined,
      errors: r.res && !r.res.ok ? r.res.errors : [],
    })),
  };
}

async function existingIds(ctx: ServiceContext, kind: DataSource["kind"], ids: string[]): Promise<Set<string>> {
  if (kind === "provider_events" || kind === "webhook") return ctx.repo.existingEventIds(ctx.workspaceId, ids);
  if (kind === "ledger") {
    const all = new Set((await ctx.repo.listLedgerEntries(ctx.workspaceId)).map((l) => l.id));
    return new Set(ids.filter((i) => all.has(i)));
  }
  const all = new Set((await ctx.repo.listChanges(ctx.workspaceId)).map((c) => c.id));
  return new Set(ids.filter((i) => all.has(i)));
}

/**
 * Imports a file: raw rows are kept verbatim (accepted or not), valid rows are
 * normalized, events already seen are counted as duplicates and not written
 * again. The analysis pipeline then rebuilds derived state.
 */
export async function executeImport(ctx: ServiceContext, req: ImportRequest, opts: { rebuild?: boolean } = {}) {
  await requireRole(ctx, "analyst");
  const parsed = parseOrThrow(req.fileName, req.content);
  const mapping: FieldMapping = req.mapping ? { ...req.mapping, kind: req.kind } : suggestMapping(req.kind, parsed.columns);
  const missing = missingRequired(mapping);
  if (missing.length) throw new ServiceError("invalid", `Map the required fields first: ${missing.join(", ")}`);
  const sourceName = req.sourceName.trim().slice(0, 120) || req.fileName;
  const now = ctx.now();
  const demo = req.demo ?? false;
  const source: DataSource = {
    id: sourceIdFor(ctx.workspaceId, sourceName, req.kind),
    workspaceId: ctx.workspaceId,
    name: sourceName,
    kind: req.kind,
    provider: mapping.defaultProvider,
    connection: demo ? "synthetic" : req.kind === "webhook" ? "webhook" : "file_import",
    status: "active",
    createdAt: now,
    demo,
  };
  const existingSource = (await ctx.repo.listSources(ctx.workspaceId)).find((s) => s.id === source.id);
  await ctx.repo.upsertSource(existingSource ? { ...existingSource, status: "active" } : source);

  const jobId = randomId("imp");
  const raws: RawEvent[] = [];
  const records: AnyRecord[] = [];
  const errors: RowError[] = parsed.errors.map((e) => ({ ...e, level: "error" as const }));
  for (const row of parsed.rows) {
    const rawId = rawIdFor(ctx.workspaceId, source.id, row.raw);
    const digest = sha256(row.raw);
    const res = normalizeRow(req.kind, row, mapping, { workspaceId: ctx.workspaceId, sourceName, rawEventId: rawId, rawSha256: digest, ingestedAt: demo ? rowIngestedAt(row, now) : now, demo });
    raws.push({
      id: rawId,
      workspaceId: ctx.workspaceId,
      sourceId: source.id,
      importJobId: jobId,
      format: parsed.format,
      payload: row.raw,
      fields: row.values,
      sha256: digest,
      receivedAt: now,
      accepted: res.ok,
      demo,
    });
    if (res.ok) {
      records.push(res.value);
      errors.push(...res.warnings);
    } else errors.push(...res.errors);
  }

  await ctx.repo.insertRawEvents(ctx.workspaceId, raws);
  const ids = records.map((r) => r.id);
  const existing = await existingIds(ctx, req.kind, ids);
  const seen = new Set<string>();
  const fresh = records.filter((r) => {
    if (existing.has(r.id) || seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
  const duplicates = records.length - fresh.length;
  if (req.kind === "ledger") await ctx.repo.putLedgerEntries(ctx.workspaceId, fresh as LedgerEntry[]);
  else if (req.kind === "engineering") await ctx.repo.putChanges(ctx.workspaceId, fresh as EngineeringChange[]);
  else await ctx.repo.putCanonicalEvents(ctx.workspaceId, fresh as CanonicalEvent[]);

  const job: ImportJob = {
    id: jobId,
    workspaceId: ctx.workspaceId,
    sourceId: source.id,
    fileName: req.fileName.slice(0, 200),
    format: demo ? "demo" : parsed.format,
    kind: req.kind,
    status: "completed",
    totalRows: parsed.rows.length + parsed.errors.length,
    imported: fresh.length,
    duplicates,
    rejected: parsed.rows.length - records.length + parsed.errors.length,
    errors: errors.slice(0, 500),
    mapping: { fields: mapping.fields, amountUnit: mapping.amountUnit, assumeOffset: mapping.assumeOffset, defaultProvider: mapping.defaultProvider, defaultRoute: mapping.defaultRoute },
    createdBy: ctx.accountId,
    createdAt: now,
    completedAt: ctx.now(),
    demo,
  };
  await ctx.repo.saveImportJob(job);
  await audit(ctx, "import.completed", "import_job", jobId, { fileName: job.fileName, kind: req.kind, imported: job.imported, duplicates, rejected: job.rejected, demo });
  const pipeline = opts.rebuild === false ? undefined : await rebuild(ctx, { reason: `import ${jobId}` });
  return { job, pipeline };
}

/** Demo rows may carry their own ingestion time (to reproduce late webhooks); real imports use the import time. */
function rowIngestedAt(row: ParsedRow, now: string): string {
  const v = row.values.ingested_at;
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v).toISOString() : now;
}

/**
 * Re-normalizes stored raw rows with the current normalization rules. Raw
 * records are never modified; canonical events are replaced only when the
 * normalization version increased.
 */
export async function reprocessRaw(ctx: ServiceContext, jobId: string) {
  await requireRole(ctx, "admin");
  const job = (await ctx.repo.listImportJobs(ctx.workspaceId, 1000)).find((j) => j.id === jobId);
  if (!job?.mapping) throw new ServiceError("not_found", "Import job not found or has no stored mapping");
  if (job.kind !== "provider_events" && job.kind !== "webhook") throw new ServiceError("invalid", "Only event imports can be reprocessed");
  const source = (await ctx.repo.listSources(ctx.workspaceId)).find((s) => s.id === job.sourceId);
  const raws = await ctx.repo.listRawEventsByJob(ctx.workspaceId, jobId);
  const mapping: FieldMapping = { ...job.mapping, kind: job.kind };
  const out: CanonicalEvent[] = [];
  for (const r of raws.filter((x) => x.fields)) {
    const res = normalizeProviderEvent(0, r.fields ?? {}, mapping, {
      workspaceId: ctx.workspaceId,
      sourceName: source?.name ?? job.fileName,
      rawEventId: r.id,
      rawSha256: r.sha256,
      ingestedAt: r.receivedAt,
      demo: r.demo,
    });
    if (res.ok) out.push(res.value);
  }
  await ctx.repo.putCanonicalEvents(ctx.workspaceId, out);
  await audit(ctx, "import.reprocessed", "import_job", jobId, { normalizationVersion: NORMALIZATION_VERSION, events: out.length });
  return { reprocessed: out.length, normalizationVersion: NORMALIZATION_VERSION, pipeline: await rebuild(ctx, { reason: `reprocess ${jobId}` }) };
}
