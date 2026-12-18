import { format as fmtMoney, fromJSON, type MoneyJSON } from "../../../src/domain/money";

export const money = (m?: MoneyJSON | null) => {
  if (!m) return "—";
  try {
    return fmtMoney(fromJSON(m));
  } catch {
    return `${m.amount} ${m.currency} (minor units)`;
  }
};

export const moneyList = (list?: MoneyJSON[]) => (list?.length ? list.map(money) : ["—"]);

export function time(iso?: string, withDate = false): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const t = d.toISOString();
  return withDate ? `${t.slice(0, 10)} ${t.slice(11, 19)} UTC` : `${t.slice(11, 19)}`;
}

export function dateTime(iso?: string): string {
  return time(iso, true);
}

export function ago(iso: string | undefined, asOf: string | undefined): string {
  if (!iso || !asOf) return "";
  const s = Math.round((Date.parse(asOf) - Date.parse(iso)) / 1000);
  if (s < 0) return "after the analysis clock";
  if (s < 90) return `${s}s before`;
  if (s < 5400) return `${Math.round(s / 60)} min before`;
  return `${(s / 3600).toFixed(1)} h before`;
}

export const label = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export function duration(seconds?: number): string {
  if (seconds === undefined) return "—";
  if (seconds < 120) return `${seconds}s`;
  return `${Math.round(seconds / 60)} min`;
}
