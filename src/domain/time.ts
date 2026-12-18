/** Time helpers. All stored timestamps are UTC ISO-8601 with milliseconds. */

const OFFSET_RE = /(Z|[+-]\d{2}:?\d{2})$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i;

export class TimeError extends Error {}

/**
 * Normalizes a timestamp to UTC ISO. A timestamp without an explicit offset is
 * rejected unless `assumeOffset` (e.g. "+01:00") is given: guessing a timezone
 * silently reorders events.
 */
export function normalizeTimestamp(input: string | number, assumeOffset?: string): string {
  if (typeof input === "number") {
    if (!Number.isFinite(input) || !Number.isInteger(input)) throw new TimeError(`Invalid epoch timestamp ${input}`);
    // Seconds vs milliseconds: anything below 1e11 is seconds (before year 5138 in seconds).
    const ms = input < 1e11 ? input * 1000 : input;
    return checked(new Date(ms), String(input));
  }
  const raw = input.trim();
  if (/^\d{9,13}$/.test(raw)) return normalizeTimestamp(Number(raw));
  if (!ISO_RE.test(raw)) throw new TimeError(`Unrecognized timestamp "${input}"`);
  let s = raw.replace(" ", "T");
  if (!OFFSET_RE.test(s)) {
    if (!assumeOffset) throw new TimeError(`Timestamp "${input}" has no timezone offset; map a timezone for this column`);
    s += assumeOffset;
  }
  // Trim sub-millisecond digits so Date parses consistently.
  s = s.replace(/(\.\d{3})\d+/, "$1");
  return checked(new Date(s), input);
}

function checked(d: Date, original: string): string {
  const t = d.getTime();
  if (Number.isNaN(t)) throw new TimeError(`Invalid timestamp "${original}"`);
  const y = d.getUTCFullYear();
  if (y < 2000 || y > 2100) throw new TimeError(`Timestamp "${original}" is outside 2000–2100`);
  return d.toISOString();
}

export function ms(iso: string): number {
  return Date.parse(iso);
}

export function minutesBetween(a: string, b: string): number {
  return Math.floor((ms(b) - ms(a)) / 60000); // money-check: allow (time, not money)
}

export function addMinutes(iso: string, minutes: number): string {
  return new Date(ms(iso) + minutes * 60000).toISOString();
}

export function maxIso(a: string, b: string): string {
  return a >= b ? a : b;
}

export function minIso(a: string, b: string): string {
  return a <= b ? a : b;
}
