/**
 * Plain statistics over payment counts. These are counts and rates, never
 * money, so floating point is appropriate here.
 */

export function twoProportionZ(x1: number, n1: number, x2: number, n2: number): number {
  if (n1 === 0 || n2 === 0) return 0;
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const p = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (se === 0) return p1 === p2 ? 0 : p1 > p2 ? 99 : -99;
  return (p1 - p2) / se;
}

export function fmt(x: number, digits = 2): string {
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  return x.toFixed(digits);
}

export function pct(x: number, n: number): string {
  return n === 0 ? "0%" : `${((100 * x) / n).toFixed(1)}%`;
}
