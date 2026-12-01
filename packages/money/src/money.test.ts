import { describe, expect, it } from "vitest";
import {
  ASSETS,
  addMoney,
  applyBps,
  compareMoney,
  convert,
  divRound,
  formatMoney,
  formatRate,
  fromMinorString,
  money,
  MoneyError,
  parseMoney,
  parseRate,
  subMoney,
  toMinorString,
} from "./index.js";

describe("assets", () => {
  it("USDC and EURC use 6 decimals on Arc (ERC-20 interface)", () => {
    expect(ASSETS.USDC.decimals).toBe(6);
    expect(ASSETS.EURC.decimals).toBe(6);
  });
});

describe("asset validation", () => {
  it("rejects inherited object keys as asset codes", () => {
    for (const bad of ["__proto__", "toString", "constructor", "hasOwnProperty"]) {
      // @ts-expect-error not an asset code
      expect(() => money(1n, bad), bad).toThrow(MoneyError);
      // @ts-expect-error not an asset code
      expect(() => parseRate("1", "USDC", bad), bad).toThrow(MoneyError);
    }
  });
});

describe("parseMoney", () => {
  it("parses whole and fractional amounts exactly", () => {
    expect(parseMoney("10000", "USDC").minor).toBe(10_000_000_000n);
    expect(parseMoney("9180.5", "EURC").minor).toBe(9_180_500_000n);
    expect(parseMoney("0.000001", "USDC").minor).toBe(1n);
  });

  it("accepts thousands separators", () => {
    expect(parseMoney("1,234,567.89", "USDC").minor).toBe(1_234_567_890_000n);
  });

  it("parses negatives", () => {
    expect(parseMoney("-3.5", "USDC").minor).toBe(-3_500_000n);
  });

  it("rejects more precision than the asset has", () => {
    expect(() => parseMoney("0.0000001", "USDC")).toThrow(/precision/);
  });

  it("rejects garbage, exponents and empty input", () => {
    for (const bad of ["", "abc", "1e5", "1.2.3", "--1", "1,23.4", " ", "NaN"]) {
      expect(() => parseMoney(bad, "USDC"), bad).toThrow();
    }
  });

  it("avoids the floating point trap", () => {
    const sum = addMoney(parseMoney("0.1", "USDC"), parseMoney("0.2", "USDC"));
    expect(sum).toEqual(parseMoney("0.3", "USDC"));
  });
});

describe("arithmetic", () => {
  it("adds and subtracts in the same currency", () => {
    const a = money(5_000_000n, "USDC");
    const b = money(2_500_000n, "USDC");
    expect(addMoney(a, b).minor).toBe(7_500_000n);
    expect(subMoney(a, b).minor).toBe(2_500_000n);
  });

  it("refuses to mix currencies", () => {
    expect(() => addMoney(money(1n, "USDC"), money(1n, "EURC"))).toThrow(/currency/i);
    expect(() => compareMoney(money(1n, "USDC"), money(1n, "EURC"))).toThrow(/currency/i);
  });

  it("compares", () => {
    expect(compareMoney(money(1n, "USDC"), money(2n, "USDC"))).toBe(-1);
    expect(compareMoney(money(2n, "USDC"), money(2n, "USDC"))).toBe(0);
    expect(compareMoney(money(3n, "USDC"), money(2n, "USDC"))).toBe(1);
  });

  it("refuses non-bigint minor amounts", () => {
    // @ts-expect-error numbers are not allowed
    expect(() => money(1.5, "USDC")).toThrow();
  });
});

describe("divRound", () => {
  it("halfUp rounds ties away from zero", () => {
    expect(divRound(5n, 10n, "halfUp")).toBe(1n);
    expect(divRound(15n, 10n, "halfUp")).toBe(2n);
    expect(divRound(-15n, 10n, "halfUp")).toBe(-2n);
    expect(divRound(14n, 10n, "halfUp")).toBe(1n);
    expect(divRound(-14n, 10n, "halfUp")).toBe(-1n);
    expect(divRound(16n, 10n, "halfUp")).toBe(2n);
  });
});

describe("applyBps", () => {
  it("takes 30 bps of $10,000 exactly", () => {
    expect(applyBps(parseMoney("10000", "USDC"), 30n, "halfEven")).toEqual(
      parseMoney("30", "USDC"),
    );
  });

  it("rounds per the requested mode", () => {
    // 1 minor unit * 5000 bps = 0.5 minor units
    const one = money(1n, "USDC");
    expect(applyBps(one, 5000n, "floor").minor).toBe(0n);
    expect(applyBps(one, 5000n, "ceil").minor).toBe(1n);
    expect(applyBps(one, 5000n, "halfEven").minor).toBe(0n);
    expect(applyBps(money(3n, "USDC"), 5000n, "halfEven").minor).toBe(2n);
  });
});

describe("rates", () => {
  it("parses and formats a rate at 18-decimal precision", () => {
    const r = parseRate("0.918", "USDC", "EURC");
    expect(r.scaled).toBe(918_000_000_000_000_000n);
    expect(formatRate(r)).toBe("0.918");
  });

  it("formats to a maximum number of decimals, rounding half-up", () => {
    expect(formatRate(parseRate("1.08999", "EURC", "USDC"), 4)).toBe("1.09");
    expect(formatRate(parseRate("1.08994", "EURC", "USDC"), 4)).toBe("1.0899");
    expect(formatRate(parseRate("1.08985", "EURC", "USDC"), 4)).toBe("1.0899");
    expect(formatRate(parseRate("0.91845", "USDC", "EURC"), 4)).toBe("0.9185");
    expect(formatRate(parseRate("0.9999996", "USDC", "EURC"), 6)).toBe("1");
    expect(formatRate(parseRate("1.5", "EURC", "USDC"), 0)).toBe("2");
  });

  it("accepts an explicit rounding mode for formatting", () => {
    const r = parseRate("1.08999", "EURC", "USDC");
    expect(formatRate(r, 4, "floor")).toBe("1.0899");
    expect(formatRate(r, 4, "ceil")).toBe("1.09");
  });

  it("rejects an out-of-range decimals count", () => {
    const r = parseRate("1", "EURC", "USDC");
    expect(() => formatRate(r, 19)).toThrow(MoneyError);
    expect(() => formatRate(r, -1)).toThrow(MoneyError);
    expect(() => formatRate(r, 1.5)).toThrow(MoneyError);
  });

  it("rejects non-positive rates", () => {
    expect(() => parseRate("0", "USDC", "EURC")).toThrow();
    expect(() => parseRate("-1", "USDC", "EURC")).toThrow();
  });

  it("converts $10,000 at 0.918 to exactly €9,180", () => {
    const r = parseRate("0.918", "USDC", "EURC");
    const out = convert(parseMoney("10000", "USDC"), r, "floor");
    expect(out).toEqual(parseMoney("9180", "EURC"));
  });

  it("rounds conversions per the requested mode", () => {
    const r = parseRate("0.9183337", "USDC", "EURC");
    const amt = parseMoney("1", "USDC");
    expect(convert(amt, r, "floor").minor).toBe(918_333n);
    expect(convert(amt, r, "ceil").minor).toBe(918_334n);
  });

  it("refuses a rate for the wrong currency", () => {
    const r = parseRate("0.918", "USDC", "EURC");
    expect(() => convert(parseMoney("1", "EURC"), r, "floor")).toThrow(/currency/i);
  });
});

describe("minor-unit strings (API wire format)", () => {
  it("round-trips", () => {
    const m = parseMoney("9180.25", "EURC");
    expect(toMinorString(m)).toBe("9180250000");
    expect(fromMinorString("9180250000", "EURC")).toEqual(m);
  });

  it("rejects decimals and junk on the wire", () => {
    for (const bad of ["1.5", "", "1e6", "abc", "+5"]) {
      expect(() => fromMinorString(bad, "EURC"), bad).toThrow();
    }
  });
});

describe("formatMoney", () => {
  it("shows symbol, thousands separators and two decimals", () => {
    expect(formatMoney(parseMoney("9180", "EURC"))).toBe("€9,180.00");
    expect(formatMoney(parseMoney("1234567.891", "USDC"))).toBe("$1,234,567.89");
    expect(formatMoney(parseMoney("0", "USDC"))).toBe("$0.00");
  });

  it("rounds half-even for display only", () => {
    expect(formatMoney(parseMoney("0.005", "USDC"))).toBe("$0.00");
    expect(formatMoney(parseMoney("0.015", "USDC"))).toBe("$0.02");
    expect(formatMoney(parseMoney("0.005001", "USDC"))).toBe("$0.01");
  });

  it("formats negatives with a leading minus", () => {
    expect(formatMoney(parseMoney("-3000", "USDC"))).toBe("-$3,000.00");
  });

  it("can show the asset code instead of the symbol", () => {
    expect(formatMoney(parseMoney("10000", "USDC"), { display: "code" })).toBe("10,000.00 USDC");
  });
});
