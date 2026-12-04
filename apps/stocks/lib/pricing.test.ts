import { describe, expect, it } from "vitest";
import { LIMITS, QuoteError, WAD, daysUntil, formatUnits, priceQuote } from "./pricing";

// 250 USD per share: the oracle mid is 0.004 shares per USDC.
const MID = WAD / 250n;
const NOW = 1_800_000_000n;
const base = {
  side: "buy" as const,
  usdcNotional: 1_000_000_000n, // 1,000 USDC
  days: 365,
  midRate: MID,
  vol: 0.25,
  dividendYield: 0.005,
  now: NOW,
};

/** LockManager._checkEconomics, restated: amounts match the rate to one unit. */
function matchesRate(t: ReturnType<typeof priceQuote>, side: "buy" | "sell"): boolean {
  const [baseAmt, quoteAmt] =
    side === "buy" ? [t.deliverAmount, t.receiveAmount] : [t.receiveAmount, t.deliverAmount];
  const expected = (baseAmt * t.rate) / WAD;
  const diff = expected > quoteAmt ? expected - quoteAmt : quoteAmt - expected;
  return diff <= 1n;
}

describe("priceQuote", () => {
  it("prices a one-year forward at spot plus carry less dividends", () => {
    const t = priceQuote(base);
    expect(t.spotPrice).toBe(250n * WAD);
    expect(t.carryBps).toBe(400n); // 4.5% − 0.5%
    expect(t.forwardPrice).toBe(260n * WAD);
    // 1,000 USDC buys 1000/260 = 3.846153 shares.
    expect(t.shares).toBe(3_846_153n);
    expect(t.deliverAmount).toBe(base.usdcNotional);
    expect(t.receiveAmount).toBe(t.shares);
    expect(matchesRate(t, "buy")).toBe(true);
  });

  it("keeps every signed amount inside LockManager's bounds", () => {
    for (const days of [1, 7, 30, 90, 180, 365]) {
      for (const vol of [0.1, 0.25, 0.55, 2]) {
        for (const side of ["buy", "sell"] as const) {
          for (const usdcNotional of [LIMITS.minNotional, 1_234_567_891n, LIMITS.maxNotional]) {
            const t = priceQuote({ ...base, side, days, vol, usdcNotional });
            expect(matchesRate(t, side)).toBe(true);
            const minDep = (usdcNotional * 1000n + 9999n) / 10_000n;
            const maxDep = (usdcNotional * 3000n) / 10_000n;
            expect(t.deposit >= minDep && t.deposit <= maxDep).toBe(true);
            expect(t.fee <= (usdcNotional * 100n) / 10_000n).toBe(true);
            const dev = t.rate > MID ? t.rate - MID : MID - t.rate;
            expect(dev * 10_000n <= MID * LIMITS.maxQuoteDeviationBps).toBe(true);
          }
        }
      }
    }
  });

  it("sizes the deposit from volatility over the tenor, within 10–30%", () => {
    expect(priceQuote({ ...base, days: 30 }).depositBps).toBe(1000n);
    expect(priceQuote({ ...base, days: 365 }).depositBps).toBe(2500n);
    expect(priceQuote({ ...base, days: 365, vol: 0.55 }).depositBps).toBe(3000n);
  });

  it("sells later: delivers shares, receives the USDC notional", () => {
    const t = priceQuote({ ...base, side: "sell", days: 30 });
    expect(t.receiveAmount).toBe(base.usdcNotional);
    expect(t.deliverAmount).toBe(t.shares);
    expect(matchesRate(t, "sell")).toBe(true);
  });

  it("sets maturity past the minimum tenor and expiry two minutes out", () => {
    expect(priceQuote({ ...base, days: 1 }).maturity).toBe(NOW + 86_400n + 300n);
    expect(priceQuote({ ...base, days: 365 }).maturity).toBe(NOW + 365n * 86_400n);
    expect(priceQuote(base).expiry).toBe(NOW + 120n);
  });

  it("refuses dates and amounts outside the product", () => {
    expect(() => priceQuote({ ...base, days: 0 })).toThrow(QuoteError);
    expect(() => priceQuote({ ...base, days: 366 })).toThrow(QuoteError);
    expect(() => priceQuote({ ...base, days: 1.5 })).toThrow(QuoteError);
    expect(() => priceQuote({ ...base, usdcNotional: 9_999_999n })).toThrow(QuoteError);
    expect(() => priceQuote({ ...base, usdcNotional: LIMITS.maxNotional + 1n })).toThrow(
      QuoteError,
    );
    expect(() => priceQuote({ ...base, midRate: 0n })).toThrow(QuoteError);
  });
});

describe("helpers", () => {
  it("counts days to a UTC date", () => {
    const now = Date.parse("2026-12-04T10:00:00Z");
    expect(daysUntil("2026-12-05", now)).toBe(1);
    expect(daysUntil("2027-12-04", now)).toBe(365);
    expect(daysUntil("nonsense", now)).toBeNaN();
  });

  it("formats fixed-point values", () => {
    expect(formatUnits(260n * WAD, 18, 2)).toBe("260.00");
    expect(formatUnits(3_846_153n, 6, 4)).toBe("3.8462");
    expect(formatUnits(1_234_567_891n, 6, 2)).toBe("1,234.57");
  });
});
