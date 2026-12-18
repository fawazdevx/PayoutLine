import { describe, expect, test } from "bun:test";
import {
  MoneyBag,
  add,
  bpsDifference,
  convert,
  divRound,
  format,
  fromDecimalString,
  fromMinorNumber,
  fromMinorString,
  money,
  percentageOf,
  sum,
  toDecimalString,
  withinBps,
} from "../src/domain/money";

describe("money construction (ISC-1, ISC-2, ISC-3)", () => {
  test("rejects fractional numbers, NaN and missing currency", () => {
    expect(() => fromMinorNumber(10.1, "USD")).toThrow();
    expect(() => fromMinorNumber(Number.NaN, "USD")).toThrow();
    expect(() => fromMinorNumber(2 ** 60, "USD")).toThrow();
    // @ts-expect-error amount must be bigint
    expect(() => money(100, "USD")).toThrow();
    expect(() => money(100n, "")).toThrow();
  });

  test("uses ISO 4217 exponents", () => {
    expect(fromDecimalString("1500.25", "USD").amount).toBe(150025n);
    expect(fromDecimalString("1500", "JPY").amount).toBe(1500n);
    expect(fromDecimalString("1.005", "KWD").amount).toBe(1005n);
    expect(fromDecimalString("41200000.10", "NGN").amount).toBe(4120000010n);
    expect(() => fromDecimalString("1.5", "JPY")).toThrow(/precision/);
    expect(() => fromDecimalString("1.001", "USD")).toThrow(/precision/);
    expect(fromDecimalString("1.500", "USD").amount).toBe(150n);
    expect(() => money(1n, "XYZ")).toThrow(/Unknown currency/);
  });

  test("token decimals are exact", () => {
    expect(fromDecimalString("123.456789", "USDC").amount).toBe(123456789n);
    const eth = fromDecimalString("1.000000000000000001", "ETH");
    expect(eth.amount).toBe(1000000000000000001n);
    expect(toDecimalString(eth)).toBe("1.000000000000000001");
    expect(fromDecimalString("21000000.00000001", "BTC").amount).toBe(2100000000000001n);
  });

  test("extreme and zero values survive round trips", () => {
    const big = fromMinorString("999999999999999999999999999999", "NGN");
    expect(toDecimalString(big)).toBe("9999999999999999999999999999.99");
    expect(toDecimalString(fromMinorString("0", "USD"))).toBe("0.00");
    expect(toDecimalString(fromMinorString("-5", "USD"))).toBe("-0.05");
    expect(format(fromDecimalString("41200000.5", "NGN"))).toBe("41,200,000.50 NGN");
  });
});

describe("FX conversion (ISC-4)", () => {
  test("USD to NGN exact", () => {
    const c = convert(fromDecimalString("100.00", "USD"), "NGN", "1532.4712");
    expect(c.result.amount).toBe(15324712n);
    expect(c.residue.num).toBe(0n);
  });

  test("USD to JPY rounds half-even to 0 decimals", () => {
    // 1.50 USD * 151 = 226.5 JPY -> half-even -> 226
    expect(convert(fromDecimalString("1.50", "USD"), "JPY", "151").result.amount).toBe(226n);
    // 2.50 USD * 151 = 377.5 -> 378
    expect(convert(fromDecimalString("2.50", "USD"), "JPY", "151").result.amount).toBe(378n);
    expect(convert(fromDecimalString("1.50", "USD"), "JPY", "151", "HALF_UP").result.amount).toBe(227n);
  });

  test("USD to USDC changes exponent 2 -> 6", () => {
    expect(convert(fromDecimalString("10.01", "USD"), "USDC", "0.9998").result.amount).toBe(10007998n);
  });

  test("residue is reported", () => {
    const c = convert(fromDecimalString("0.01", "USD"), "NGN", "1532.4712");
    // exact = 1532.4712 * 1 / 100 * 100 = 1532.4712 kobo... 0.01 USD = 1 cent -> 15.324712 NGN = 1532.4712 kobo
    expect(c.result.amount).toBe(1532n);
    expect(c.residue.num < 0n).toBe(true);
  });

  test("divRound modes", () => {
    expect(divRound(5n, 2n, "HALF_EVEN")).toBe(2n);
    expect(divRound(7n, 2n, "HALF_EVEN")).toBe(4n);
    expect(divRound(-5n, 2n, "HALF_EVEN")).toBe(-2n);
    expect(divRound(5n, 2n, "HALF_UP")).toBe(3n);
    expect(divRound(5n, 2n, "DOWN")).toBe(2n);
  });
});

describe("cross-currency safety (ISC-5)", () => {
  test("adding different currencies throws", () => {
    expect(() => add(fromMinorString("1", "USD"), fromMinorString("1", "NGN"))).toThrow(/mismatch/);
    expect(() => sum([fromMinorString("1", "USD"), fromMinorString("1", "NGN")], "USD")).toThrow();
  });

  test("MoneyBag keeps currencies apart", () => {
    const bag = new MoneyBag().add(fromMinorString("100", "USD")).add(fromMinorString("5", "NGN")).add(fromMinorString("50", "USD"));
    expect(bag.toJSON()).toEqual([
      { amount: "5", currency: "NGN", count: 1 },
      { amount: "150", currency: "USD", count: 2 },
    ]);
  });

  test("tolerance and bps are integer-exact", () => {
    const e = fromMinorString("1000000", "NGN");
    expect(withinBps(e, fromMinorString("1005000", "NGN"), 50)).toBe(true);
    expect(withinBps(e, fromMinorString("1005001", "NGN"), 50)).toBe(false);
    expect(bpsDifference(e, fromMinorString("1012345", "NGN"))).toBe("123.45");
    expect(bpsDifference(e, fromMinorString("990000", "NGN"))).toBe("-100.00");
    expect(percentageOf(fromMinorString("10000", "USD"), 150).amount).toBe(150n);
  });
});
