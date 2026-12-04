import { describe, expect, it } from "vitest";
import {
  amountsMatchRate,
  cancelSplit,
  claimPayout,
  parseWad,
  percentile,
  reserveOf,
  summary,
  toAssets,
  toShares,
  units,
  utilisationBoundary,
  utilisationRefuses,
  WAD,
} from "./math.js";

describe("rates", () => {
  it("parses the API's decimal rate exactly", () => {
    expect(parseWad("0.918")).toBe(918n * 10n ** 15n);
    expect(parseWad("1")).toBe(WAD);
    expect(parseWad("1.000000000000000001")).toBe(WAD + 1n);
    expect(() => parseWad("1e3")).toThrow();
  });

  it("checks amounts against the rate within one minor unit, both sides", () => {
    const rate = parseWad("0.918");
    // sell_base: deliver 1 USDC, receive 0.918 EURC.
    expect(amountsMatchRate("sell_base", 1_000_000n, 918_000n, rate)).toBe(true);
    expect(amountsMatchRate("sell_base", 1_000_000n, 917_999n, rate)).toBe(true);
    expect(amountsMatchRate("sell_base", 1_000_000n, 917_998n, rate)).toBe(false);
    // buy_base: deliver EURC, receive USDC.
    expect(amountsMatchRate("buy_base", 918_000n, 1_000_000n, rate)).toBe(true);
    expect(amountsMatchRate("buy_base", 920_000n, 1_000_000n, rate)).toBe(false);
  });
});

describe("cancel", () => {
  it("takes the cost from the deposit first and refunds the rest", () => {
    expect(cancelSplit(10n, 50n)).toEqual({ fromDeposit: 10n, refunded: 40n, extra: 0n });
    expect(cancelSplit(50n, 50n)).toEqual({ fromDeposit: 50n, refunded: 0n, extra: 0n });
  });
  it("pulls what the deposit does not cover from the customer", () => {
    expect(cancelSplit(70n, 50n)).toEqual({ fromDeposit: 50n, refunded: 0n, extra: 20n });
    expect(cancelSplit(0n, 50n)).toEqual({ fromDeposit: 0n, refunded: 50n, extra: 0n });
  });
});

describe("pool utilisation bound", () => {
  const s = { totalAssets: 40_009_000n, reserved: 1_000_000n, capBps: 6_000n, reserveBps: 1_000n };

  it("finds the largest notional the cap allows, exactly at the edge", () => {
    const b = utilisationBoundary(s)!;
    // floor(40.009 * 0.6) - 1 = 23.0054 USDC of reserve.
    expect(b.maxReserve).toBe(23_005_400n);
    expect(reserveOf(b.maxNotional, s.reserveBps)).toBe(b.maxReserve);
    expect(utilisationRefuses(s, reserveOf(b.maxNotional, s.reserveBps))).toBe(false);
    expect(utilisationRefuses(s, reserveOf(b.maxNotional + 1n, s.reserveBps))).toBe(true);
  });

  it("holds for awkward reserve rates and pool sizes", () => {
    for (const reserveBps of [1n, 7n, 333n, 1_000n, 2_500n, 10_000n]) {
      for (const totalAssets of [1_000_001n, 40_009_123n, 999_999_999n]) {
        const t = { ...s, totalAssets, reserveBps, reserved: 123n };
        const b = utilisationBoundary(t)!;
        expect(utilisationRefuses(t, reserveOf(b.maxNotional, reserveBps))).toBe(false);
        expect(utilisationRefuses(t, reserveOf(b.maxNotional + 1n, reserveBps))).toBe(true);
      }
    }
  });

  it("is null when even the smallest reserve is refused", () => {
    expect(utilisationBoundary({ ...s, reserved: 24_005_400n })).toBeNull();
  });
});

describe("ERC-4626 with a 6-decimal offset", () => {
  it("converts as OpenZeppelin rounds (down)", () => {
    // Empty pool: 1 asset unit = 10^6 shares.
    expect(toShares(10_000_000n, 0n, 0n)).toBe(10_000_000n * 10n ** 6n);
    const shares = toShares(10_000_000n, 40_009_000n, 40_000_000n * 10n ** 6n);
    expect(shares).toBe((10_000_000n * (40_000_000n * 10n ** 6n + 10n ** 6n)) / 40_009_001n);
    expect(toAssets(shares, 50_009_000n, 40_000_000n * 10n ** 6n + shares)).toBeLessThanOrEqual(
      10_000_000n,
    );
  });

  it("pays the lower of value now and value at request", () => {
    expect(claimPayout(50n, 100n, 1_000n, 600n)).toBe(500n);
    expect(claimPayout(50n, 100n, 1_000n, 400n)).toBe(400n);
  });
});

describe("statistics and formatting", () => {
  it("takes percentiles by nearest rank", () => {
    const v = [5, 1, 4, 2, 3, 6, 7, 8, 9, 10];
    expect(percentile(v, 50)).toBe(5);
    expect(percentile(v, 95)).toBe(10);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBeNaN();
    expect(summary([3, 1, 2])).toEqual({ n: 3, p50: 2, p95: 3, max: 3 });
  });

  it("prints minor units as decimals", () => {
    expect(units(1_500_000n)).toBe("1.5");
    expect(units(1_000_000n)).toBe("1");
    expect(units(-1n)).toBe("-0.000001");
    expect(units(0n)).toBe("0");
  });
});
