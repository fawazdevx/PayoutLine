/**
 * Exact money arithmetic. Every amount is a bigint count of the currency's
 * smallest unit (minor units for fiat, base units for tokens), always tagged
 * with its currency. Floats never touch an amount.
 */

export type AssetKind = "fiat" | "token";

export interface AssetSpec {
  code: string;
  kind: AssetKind;
  /** ISO 4217 minor-unit exponent for fiat; token decimals for tokens. */
  exponent: number;
  name: string;
}

const FIAT: Array<[string, number, string]> = [
  ["USD", 2, "US Dollar"],
  ["EUR", 2, "Euro"],
  ["GBP", 2, "Pound Sterling"],
  ["NGN", 2, "Naira"],
  ["GHS", 2, "Ghana Cedi"],
  ["KES", 2, "Kenyan Shilling"],
  ["ZAR", 2, "Rand"],
  ["EGP", 2, "Egyptian Pound"],
  ["TZS", 2, "Tanzanian Shilling"],
  ["UGX", 0, "Uganda Shilling"],
  ["XOF", 0, "CFA Franc BCEAO"],
  ["XAF", 0, "CFA Franc BEAC"],
  ["RWF", 0, "Rwanda Franc"],
  ["JPY", 0, "Yen"],
  ["KRW", 0, "Won"],
  ["KWD", 3, "Kuwaiti Dinar"],
  ["BHD", 3, "Bahraini Dinar"],
  ["OMR", 3, "Rial Omani"],
  ["JOD", 3, "Jordanian Dinar"],
  ["INR", 2, "Indian Rupee"],
  ["PHP", 2, "Philippine Peso"],
  ["IDR", 2, "Rupiah"],
  ["CNY", 2, "Yuan Renminbi"],
  ["SGD", 2, "Singapore Dollar"],
  ["AED", 2, "UAE Dirham"],
  ["CAD", 2, "Canadian Dollar"],
  ["AUD", 2, "Australian Dollar"],
  ["CHF", 2, "Swiss Franc"],
  ["BRL", 2, "Brazilian Real"],
  ["MXN", 2, "Mexican Peso"],
  ["COP", 2, "Colombian Peso"],
];

const TOKENS: Array<[string, number, string]> = [
  ["USDC", 6, "USD Coin"],
  ["USDT", 6, "Tether USD"],
  ["EURC", 6, "Euro Coin"],
  ["PYUSD", 6, "PayPal USD"],
  ["BTC", 8, "Bitcoin"],
  ["ETH", 18, "Ether"],
  ["SOL", 9, "Solana"],
];

const REGISTRY = new Map<string, AssetSpec>();
for (const [code, exponent, name] of FIAT) REGISTRY.set(code, { code, kind: "fiat", exponent, name });
for (const [code, exponent, name] of TOKENS) REGISTRY.set(code, { code, kind: "token", exponent, name });

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

export function assetSpec(code: string): AssetSpec {
  const spec = REGISTRY.get(code.toUpperCase());
  if (!spec) throw new MoneyError(`Unknown currency or asset "${code}"`);
  return spec;
}

export function isKnownAsset(code: string): boolean {
  return REGISTRY.has(code.toUpperCase());
}

export function knownAssets(): AssetSpec[] {
  return [...REGISTRY.values()];
}

export interface Money {
  readonly amount: bigint;
  readonly currency: string;
}

/** Wire form: amount is an integer string in minor/base units. */
export interface MoneyJSON {
  amount: string;
  currency: string;
}

const INT_RE = /^-?\d+$/;
const DEC_RE = /^(-)?(\d+)(?:\.(\d+))?$/;

export function money(amount: bigint, currency: string): Money {
  if (typeof amount !== "bigint") throw new MoneyError("Money amount must be a bigint in minor units");
  if (typeof currency !== "string" || currency.length === 0) throw new MoneyError("Money requires a currency");
  const spec = assetSpec(currency);
  return Object.freeze({ amount, currency: spec.code });
}

/** Accepts only safe integers already expressed in minor units. */
export function fromMinorNumber(n: number, currency: string): Money {
  if (!Number.isSafeInteger(n)) throw new MoneyError(`Minor-unit amount must be a safe integer, got ${n}`);
  return money(BigInt(n), currency);
}

/** Parses a minor-unit integer string such as "150000". */
export function fromMinorString(s: string, currency: string): Money {
  const t = s.trim();
  if (!INT_RE.test(t)) throw new MoneyError(`Invalid minor-unit amount "${s}"`);
  return money(BigInt(t), currency);
}

/**
 * Parses a major-unit decimal string ("1500.25") exactly. More fractional
 * digits than the currency allows is an error unless they are all zeros:
 * silently rounding an imported amount would hide a data problem.
 */
export function fromDecimalString(s: string, currency: string): Money {
  const spec = assetSpec(currency);
  const t = s.trim().replace(/_/g, "");
  const m = DEC_RE.exec(t);
  if (!m) throw new MoneyError(`Invalid decimal amount "${s}"`);
  const neg = m[1] === "-";
  const whole = m[2] ?? "0";
  let frac = m[3] ?? "";
  if (frac.length > spec.exponent) {
    const extra = frac.slice(spec.exponent);
    if (/[^0]/.test(extra)) {
      throw new MoneyError(
        `Amount "${s}" has more precision than ${spec.code} allows (${spec.exponent} decimals)`,
      );
    }
    frac = frac.slice(0, spec.exponent);
  }
  const digits = whole + frac.padEnd(spec.exponent, "0");
  const v = BigInt(digits);
  return money(neg ? -v : v, spec.code);
}

export function toJSON(m: Money): MoneyJSON {
  return { amount: m.amount.toString(), currency: m.currency };
}

export function fromJSON(j: MoneyJSON): Money {
  return fromMinorString(j.amount, j.currency);
}

/** Major-unit decimal string with exactly the currency's exponent. */
export function toDecimalString(m: Money): string {
  const { exponent } = assetSpec(m.currency);
  const neg = m.amount < 0n;
  const abs = neg ? -m.amount : m.amount;
  if (exponent === 0) return (neg ? "-" : "") + abs.toString();
  const s = abs.toString().padStart(exponent + 1, "0");
  const whole = s.slice(0, s.length - exponent);
  const frac = s.slice(s.length - exponent);
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

export function format(m: Money): string {
  const dec = toDecimalString(m);
  const [w, f] = dec.split(".");
  const neg = (w ?? "").startsWith("-");
  const digits = neg ? (w ?? "").slice(1) : (w ?? "");
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${grouped}${f !== undefined ? `.${f}` : ""} ${m.currency}`;
}

function assertSame(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new MoneyError(`Currency mismatch: ${a.currency} vs ${b.currency}; convert explicitly first`);
  }
}

export function add(a: Money, b: Money): Money {
  assertSame(a, b);
  return money(a.amount + b.amount, a.currency);
}

export function sub(a: Money, b: Money): Money {
  assertSame(a, b);
  return money(a.amount - b.amount, a.currency);
}

export function cmp(a: Money, b: Money): -1 | 0 | 1 {
  assertSame(a, b);
  return a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0;
}

export function equals(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.amount === b.amount;
}

export function abs(a: Money): Money {
  return a.amount < 0n ? money(-a.amount, a.currency) : a;
}

export function isZero(a: Money): boolean {
  return a.amount === 0n;
}

export function zero(currency: string): Money {
  return money(0n, currency);
}

export function sum(items: Money[], currency: string): Money {
  let total = 0n;
  for (const m of items) {
    if (m.currency !== currency) throw new MoneyError(`Currency mismatch in sum: expected ${currency}, got ${m.currency}`);
    total += m.amount;
  }
  return money(total, currency);
}

/**
 * Per-currency totals. This is the only sanctioned way to aggregate amounts
 * of mixed currencies: they stay separate.
 */
export class MoneyBag {
  private readonly totals = new Map<string, bigint>();
  private readonly counts = new Map<string, number>();

  add(m: Money): this {
    this.totals.set(m.currency, (this.totals.get(m.currency) ?? 0n) + m.amount);
    this.counts.set(m.currency, (this.counts.get(m.currency) ?? 0) + 1);
    return this;
  }

  get(currency: string): Money {
    return money(this.totals.get(currency) ?? 0n, currency);
  }

  currencies(): string[] {
    return [...this.totals.keys()].sort();
  }

  isEmpty(): boolean {
    return this.totals.size === 0;
  }

  toJSON(): Array<MoneyJSON & { count: number }> {
    return this.currencies().map((c) => ({
      amount: (this.totals.get(c) ?? 0n).toString(),
      currency: c,
      count: this.counts.get(c) ?? 0,
    }));
  }
}

/* ---------------------------------------------------------------- rates -- */

/** An exact positive rational, e.g. an FX rate parsed from "1532.4712". */
export interface Rational {
  readonly num: bigint;
  readonly den: bigint;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export function rational(num: bigint, den: bigint): Rational {
  if (den === 0n) throw new MoneyError("Rational with zero denominator");
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const g = gcd(num, den) || 1n;
  return { num: num / g, den: den / g };
}

export function parseRate(s: string): Rational {
  const t = s.trim();
  const m = DEC_RE.exec(t);
  if (!m || m[1] === "-") throw new MoneyError(`Invalid FX rate "${s}"`);
  const frac = m[3] ?? "";
  const r = rational(BigInt((m[2] ?? "0") + frac), 10n ** BigInt(frac.length));
  if (r.num === 0n) throw new MoneyError("FX rate must be positive");
  return r;
}

export function rateToString(r: Rational, decimals = 8): string {
  const scaled = divRound(r.num * 10n ** BigInt(decimals), r.den, "HALF_EVEN");
  const s = scaled.toString().padStart(decimals + 1, "0");
  const out = `${s.slice(0, s.length - decimals)}.${s.slice(s.length - decimals)}`;
  return out.replace(/\.?0+$/, "");
}

export type Rounding = "HALF_EVEN" | "HALF_UP" | "DOWN";

/** Integer division of n/d with the given rounding. d > 0. */
export function divRound(n: bigint, d: bigint, mode: Rounding): bigint {
  if (d <= 0n) throw new MoneyError("divRound requires a positive divisor");
  const neg = n < 0n;
  const a = neg ? -n : n;
  let q = a / d;
  const r = a % d;
  if (mode !== "DOWN" && r !== 0n) {
    const twice = r * 2n;
    if (twice > d) q += 1n;
    else if (twice === d) {
      if (mode === "HALF_UP") q += 1n;
      else if (q % 2n === 1n) q += 1n;
    }
  }
  return neg ? -q : q;
}

export interface Conversion {
  result: Money;
  rate: string;
  /** Exact unrounded result as a rational in target minor units. */
  exact: Rational;
  /** result - exact, in target minor units, as an exact rational. */
  residue: Rational;
  rounding: Rounding;
}

/**
 * Converts `m` into `to` at `rate` (units of `to` per one unit of `m.currency`,
 * both in major units) with explicit rounding to the target exponent.
 */
export function convert(m: Money, to: string, rate: Rational | string, rounding: Rounding = "HALF_EVEN"): Conversion {
  const r = typeof rate === "string" ? parseRate(rate) : rate;
  const fromExp = assetSpec(m.currency).exponent;
  const target = assetSpec(to);
  const shift = target.exponent - fromExp;
  let num = m.amount * r.num;
  let den = r.den;
  if (shift >= 0) num *= 10n ** BigInt(shift);
  else den *= 10n ** BigInt(-shift);
  const exact = rational(num, den);
  const q = divRound(num, den, rounding);
  const residue = rational(q * den - num, den);
  return { result: money(q, target.code), rate: rateToString(r), exact, residue, rounding };
}

/**
 * Relative difference |observed - expected| / |expected| compared to a
 * tolerance in basis points, in integers only.
 */
export function withinBps(expected: Money, observed: Money, toleranceBps: number): boolean {
  assertSame(expected, observed);
  if (!Number.isInteger(toleranceBps) || toleranceBps < 0) throw new MoneyError("toleranceBps must be a non-negative integer");
  const diff = observed.amount - expected.amount;
  const d = diff < 0n ? -diff : diff;
  const e = expected.amount < 0n ? -expected.amount : expected.amount;
  if (e === 0n) return d === 0n;
  return d * 10000n <= e * BigInt(toleranceBps);
}

/** Basis-point difference as a decimal string with two places, for display and evidence. */
export function bpsDifference(expected: Money, observed: Money): string {
  assertSame(expected, observed);
  const e = expected.amount < 0n ? -expected.amount : expected.amount;
  if (e === 0n) return observed.amount === 0n ? "0.00" : "inf";
  const diff = observed.amount - expected.amount;
  const hundredths = divRound(diff * 1_000_000n, e, "HALF_EVEN");
  const neg = hundredths < 0n;
  const a = neg ? -hundredths : hundredths;
  const s = a.toString().padStart(3, "0");
  return `${neg ? "-" : ""}${s.slice(0, -2)}.${s.slice(-2)}`;
}

/** Fee = fixed + amount * bps / 10000, rounded half-even to the amount's exponent. */
export function percentageOf(m: Money, bps: number, rounding: Rounding = "HALF_EVEN"): Money {
  if (!Number.isInteger(bps)) throw new MoneyError("bps must be an integer");
  return money(divRound(m.amount * BigInt(bps), 10000n, rounding), m.currency);
}
