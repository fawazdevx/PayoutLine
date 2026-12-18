/** File parsing for CSV (RFC 4180), JSON arrays and JSONL, with hard limits. */

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 20_000;

export type FileFormat = "csv" | "json" | "jsonl";

export interface ParsedRow {
  row: number;
  values: Record<string, unknown>;
  /** The row's original text (CSV line or JSON object) kept verbatim for the raw record. */
  raw: string;
}

export interface ParseResult {
  format: FileFormat;
  columns: string[];
  rows: ParsedRow[];
  errors: Array<{ row: number; code: string; message: string }>;
}

export class ParseError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function detectFormat(fileName: string, content: string): FileFormat {
  void content; // type is decided by extension; content is kept for future sniffing
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".jsonl") || lower.endsWith(".ndjson")) return "jsonl";
  if (lower.endsWith(".json")) return "json";
  throw new ParseError("unsupported_type", `Unsupported file type for "${fileName}". Use .csv, .json or .jsonl`);
}

export function parseFile(fileName: string, content: string): ParseResult {
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_FILE_BYTES) {
    throw new ParseError("file_too_large", `File is ${bytes} bytes; the limit is ${MAX_FILE_BYTES} bytes (5 MB)`);
  }
  if (content.includes("\u0000")) throw new ParseError("binary_content", "File contains binary content");
  const format = detectFormat(fileName, content);
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  if (format === "csv") return parseCsv(text);
  if (format === "jsonl") return parseJsonl(text);
  return parseJsonArray(text);
}

/* ----------------------------------------------------------------- CSV -- */

export function parseCsvRecords(text: string): Array<{ fields: string[]; line: number; raw: string }> {
  const out: Array<{ fields: string[]; line: number; raw: string }> = [];
  let fields: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let recordStartLine = 1;
  let recordStart = 0;
  let i = 0;
  const n = text.length;
  const pushRecord = (end: number) => {
    fields.push(field);
    const raw = text.slice(recordStart, end);
    if (!(fields.length === 1 && fields[0] === "")) out.push({ fields, line: recordStartLine, raw });
    fields = [];
    field = "";
  };
  while (i < n) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      if (c === "\n") line++;
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === "") {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === ",") {
      fields.push(field);
      field = "";
      i++;
      continue;
    }
    if (c === "\r" || c === "\n") {
      const end = i;
      if (c === "\r" && text[i + 1] === "\n") i++;
      i++;
      pushRecord(end);
      line++;
      recordStartLine = line;
      recordStart = i;
      continue;
    }
    field += c;
    i++;
  }
  if (inQuotes) throw new ParseError("unterminated_quote", `Unterminated quoted field starting near line ${recordStartLine}`);
  if (field !== "" || fields.length > 0) pushRecord(n);
  return out;
}

function parseCsv(text: string): ParseResult {
  const records = parseCsvRecords(text);
  const header = records.shift();
  if (!header) throw new ParseError("empty_file", "CSV has no header row");
  const columns = header.fields.map((h) => h.trim());
  if (columns.some((c) => c === "")) throw new ParseError("bad_header", "CSV header has an empty column name");
  if (new Set(columns).size !== columns.length) throw new ParseError("bad_header", "CSV header has duplicate column names");
  if (records.length > MAX_ROWS) throw new ParseError("too_many_rows", `CSV has ${records.length} rows; the limit is ${MAX_ROWS}`);
  const rows: ParsedRow[] = [];
  const errors: ParseResult["errors"] = [];
  records.forEach((r, idx) => {
    const rowNo = idx + 2;
    if (r.fields.length !== columns.length) {
      errors.push({
        row: rowNo,
        code: "column_count",
        message: `Row has ${r.fields.length} fields; header has ${columns.length}`,
      });
      return;
    }
    const values: Record<string, unknown> = {};
    columns.forEach((c, j) => {
      values[c] = r.fields[j];
    });
    rows.push({ row: rowNo, values, raw: r.raw });
  });
  return { format: "csv", columns, rows, errors };
}

/* ---------------------------------------------------------------- JSON -- */

function collectColumns(rows: ParsedRow[]): string[] {
  const seen = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r.values)) seen.add(k);
  return [...seen];
}

/**
 * JSON.parse that keeps every number as its exact source text, so an amount
 * such as 1.123456789012345678 ETH never passes through a float. Runtimes
 * without source-text access (pre-Node 21) turn any number a double cannot
 * hold exactly into an invalid marker, which amount validation then rejects.
 */
const SOURCE_TEXT = (JSON.parse("1", (_k, v, c?: { source?: string }) => c?.source ?? v) as unknown) === "1";
export function parseJsonLossless(text: string): unknown {
  return JSON.parse(text, (_k, v, c?: { source?: string }) => {
    if (typeof v !== "number") return v;
    if (SOURCE_TEXT && c?.source) return c.source;
    return Number.isSafeInteger(v) ? String(v) : "unrepresentable-number";
  });
}

function parseJsonArray(text: string): ParseResult {
  let data: unknown;
  try {
    data = parseJsonLossless(text);
  } catch (e) {
    throw new ParseError("invalid_json", `Invalid JSON: ${(e as Error).message}`);
  }
  const arr = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray((data as { events?: unknown }).events) ? (data as { events: unknown[] }).events : null;
  if (!arr) throw new ParseError("invalid_json", 'JSON must be an array of objects or {"events": [...]}');
  if (arr.length > MAX_ROWS) throw new ParseError("too_many_rows", `JSON has ${arr.length} records; the limit is ${MAX_ROWS}`);
  const rows: ParsedRow[] = [];
  const errors: ParseResult["errors"] = [];
  arr.forEach((v, idx) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      errors.push({ row: idx + 1, code: "not_object", message: "Record is not a JSON object" });
      return;
    }
    rows.push({ row: idx + 1, values: flatten(v as Record<string, unknown>), raw: JSON.stringify(v) });
  });
  return { format: "json", columns: collectColumns(rows), rows, errors };
}

function parseJsonl(text: string): ParseResult {
  const lines = text.split(/\r?\n/);
  const rows: ParsedRow[] = [];
  const errors: ParseResult["errors"] = [];
  let count = 0;
  lines.forEach((line, idx) => {
    if (line.trim() === "") return;
    count++;
    if (count > MAX_ROWS) return;
    try {
      const v = parseJsonLossless(line) as Record<string, unknown>;
      if (!v || typeof v !== "object" || Array.isArray(v)) {
        errors.push({ row: idx + 1, code: "not_object", message: "Line is not a JSON object" });
        return;
      }
      rows.push({ row: idx + 1, values: flatten(v), raw: line });
    } catch (e) {
      errors.push({ row: idx + 1, code: "invalid_json", message: `Invalid JSON: ${(e as Error).message}` });
    }
  });
  if (count > MAX_ROWS) throw new ParseError("too_many_rows", `JSONL has ${count} lines; the limit is ${MAX_ROWS}`);
  return { format: "jsonl", columns: collectColumns(rows), rows, errors };
}

/** Flattens nested objects to dotted keys (`amount.value`), keeps arrays as JSON strings. */
export function flatten(obj: Record<string, unknown>, prefix = "", out: Record<string, unknown> = {}, depth = 0): Record<string, unknown> {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v) && depth < 4) flatten(v as Record<string, unknown>, key, out, depth + 1);
    else if (Array.isArray(v)) out[key] = JSON.stringify(v);
    else out[key] = v;
  }
  return out;
}
