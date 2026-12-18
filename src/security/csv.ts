/**
 * CSV export that a spreadsheet cannot execute: any cell that begins with a
 * formula trigger (= + - @ tab CR) is prefixed with a single quote (OWASP CSV
 * injection guidance), and every cell is quoted.
 */
const TRIGGER = /^[=+\-@\t\r]/;

export function csvCell(v: unknown): string {
  let s = v === undefined || v === null ? "" : typeof v === "string" ? v : String(v);
  // A plain signed number is data, not a formula.
  if (TRIGGER.test(s) && !/^-\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(columns: string[], rows: unknown[][]): string {
  return [columns.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n");
}
