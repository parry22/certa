import { describe, expect, it } from "vitest";
import { blackCall, blackPut, normCdf } from "./black.js";
import { formatUnits, parseShares } from "./format.js";
import {
  LIMITS,
  QuoteError,
  SHARE,
  WAD,
  payoff,
  perShare,
  priceQuote,
  type PricingInput,
} from "./pricing.js";
import { quoteFromJson, quoteToJson, type StockQuote } from "./quote.js";
import { maturityOn } from "./schedule.js";
import { stockBySymbol, stockById, stockIdOf } from "./stocks.js";

const NOW = Date.parse("2026-12-04T15:00:00Z"); // Friday, market open
const AAPL = stockBySymbol("AAPL")!;
const NAV = 346n * WAD;
const MULT = 1_000500389301980219n;

function input(over: Partial<PricingInput> = {}): PricingInput {
  return {
    product: "forward",
    direction: "long",
    stock: AAPL,
    shares: 10n * SHARE,
    nav: NAV,
    multiplier: MULT,
    navUpdatedAt: NOW / 1000 - 60,
    oraclePaused: false,
    maturity: maturityOn("2027-03-19"),
    nowMs: NOW,
    ...over,
  };
}

/** The checks StockLockManager makes, mirrored. */
function expectContractAccepts(t: ReturnType<typeof priceQuote>, product: PricingInput["product"]) {
  const BPS = 10_000n;
  const minDeposit = (t.usdcNotional * LIMITS.minDepositBps + BPS - 1n) / BPS;
  const maxDeposit = (t.usdcNotional * LIMITS.maxDepositBps) / BPS;
  expect(t.deposit >= minDeposit && t.deposit <= maxDeposit).toBe(true);
  expect(t.fee <= (t.usdcNotional * LIMITS.maxFeeBps) / BPS).toBe(true);
  expect(t.usdcNotional).toBe((t.quantity * NAV) / 10n ** 20n);
  if (t.lowerStrike === t.upperStrike) {
    expect(product).not.toBe("collar");
    const dev = t.lowerStrike > NAV ? t.lowerStrike - NAV : NAV - t.lowerStrike;
    expect(dev * BPS <= NAV * LIMITS.maxQuoteDeviationBps).toBe(true);
  } else {
    expect(t.lowerStrike < t.upperStrike).toBe(true);
    expect(t.lowerStrike * BPS >= NAV * (BPS - LIMITS.maxCollarBandBps)).toBe(true);
    expect(t.upperStrike * BPS <= NAV * (BPS + LIMITS.maxCollarBandBps)).toBe(true);
  }
}

describe("priceQuote", () => {
  it("prices a forward above the NAV for a buyer and below for a seller", () => {
    const long = priceQuote(input());
    const short = priceQuote(input({ direction: "short" }));
    expect(long.lowerStrike).toBe(long.upperStrike);
    expect(long.lowerStrike > long.forward).toBe(true);
    expect(short.lowerStrike < long.forward).toBe(true);
    expect(long.forward > NAV).toBe(true); // carry, no dividend deduction on a total-return NAV
    expect(long.quantity).toBe((10n * SHARE * WAD) / MULT);
    expectContractAccepts(long, "forward");
    expectContractAccepts(short, "forward");
  });

  it("solves a zero-cost collar on both sides", () => {
    for (const direction of ["long", "short"] as const) {
      const t = priceQuote(input({ product: "collar", direction, protection: 0.1 }));
      expectContractAccepts(t, "collar");
      const f = Number(t.forward) / 1e18;
      const lo = Number(t.lowerStrike) / 1e18;
      const hi = Number(t.upperStrike) / 1e18;
      expect(lo < f && f < hi).toBe(true);
      const years = (maturityOn("2027-03-19") - NOW / 1000) / (365 * 86_400);
      const call = blackCall(f, hi, AAPL.vol, years);
      const put = blackPut(f, lo, AAPL.vol, years);
      const edge = (f * t.spreadBps) / 10_000;
      // The customer's side is worth the dealer's side less the spread.
      if (direction === "long") expect(put - call).toBeCloseTo(edge, 2);
      else expect(call - put).toBeCloseTo(edge, 2);
    }
  });

  it("prices an earnings lock with a bigger deposit and fee than a forward", () => {
    const eventTime = Date.parse("2027-01-28T21:30:00Z") / 1000;
    const maturity = Date.parse("2027-01-29T21:00:00Z") / 1000;
    const fwd = priceQuote(input({ maturity }));
    const e = priceQuote(input({ product: "earnings", eventTime, maturity }));
    expect(e.eventTime).toBe(BigInt(eventTime));
    expect(e.depositBps > fwd.depositBps).toBe(true);
    expect(e.feeBps > fwd.feeBps).toBe(true);
    expectContractAccepts(e, "earnings");
    const banded = priceQuote(
      input({ product: "earnings", eventTime, maturity, protection: 0.08 }),
    );
    expectContractAccepts(banded, "earnings");
    expect(() => priceQuote(input({ product: "earnings", eventTime: maturity, maturity }))).toThrow(
      /earnings release/,
    );
  });

  it("widens the spread and cuts the size on a weekend", () => {
    const sunday = Date.parse("2026-12-06T15:00:00Z");
    const t = priceQuote(input({ nowMs: sunday, navUpdatedAt: NOW / 1000 + 3600 * 6 }));
    expect(t.market.session).toBe("closed");
    expect(t.spreadBps).toBeGreaterThan(priceQuote(input()).spreadBps);
    expect(() =>
      priceQuote(input({ nowMs: sunday, navUpdatedAt: NOW / 1000, shares: 30n * SHARE })),
    ).toThrow(/at most 6,250 USDC/);
  });

  it("pauses during a corporate action or on a stale price", () => {
    expect(() => priceQuote(input({ oraclePaused: true }))).toThrow(QuoteError);
    expect(() => priceQuote(input({ navUpdatedAt: NOW / 1000 - 5 * 86_400 }))).toThrow(/too old/);
  });

  it("refuses bad sizes, dates and collar widths", () => {
    expect(() => priceQuote(input({ shares: SHARE / 100n }))).toThrow(/at least 10 USDC/);
    expect(() => priceQuote(input({ shares: 100n * SHARE }))).toThrow(/at most 25,000/);
    expect(() => priceQuote(input({ maturity: NOW / 1000 + 3600 }))).toThrow(/maturity/);
    expect(() => priceQuote(input({ product: "collar", protection: 0.5 }))).toThrow(/collar width/);
  });
});

describe("payoff", () => {
  it("matches the contract's examples", () => {
    const lo = 270n * WAD;
    const hi = 330n * WAD;
    expect(payoff("long", SHARE, lo, hi, 350n * WAD)).toBe(20_000_000n);
    expect(payoff("long", SHARE, lo, hi, 250n * WAD)).toBe(-20_000_000n);
    expect(payoff("short", SHARE, lo, hi, 310n * WAD)).toBe(0n);
    expect(payoff("short", 10n * SHARE, 300n * WAD, 300n * WAD, 360n * WAD)).toBe(-600_000_000n);
  });

  it("converts a NAV to a per-share price with the multiplier", () => {
    expect(perShare(NAV, MULT) < NAV).toBe(true);
    expect(perShare(NAV, WAD)).toBe(NAV);
  });
});

describe("helpers", () => {
  it("normCdf and put-call parity", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 7);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(blackCall(100, 100, 0.2, 1)).toBeCloseTo(7.9656, 3);
    expect(blackCall(100, 90, 0.3, 0.5) - blackPut(100, 90, 0.3, 0.5)).toBeCloseTo(10, 6);
  });

  it("parses shares and formats amounts", () => {
    expect(parseShares("12.5")).toBe(1_250_000_000n);
    expect(parseShares("0")).toBeNull();
    expect(parseShares("1.123456789")).toBeNull();
    expect(formatUnits(-1_234_567_890n, 6, 2)).toBe("-1,234.57");
  });

  it("round-trips a quote through JSON and maps stock ids", () => {
    const q: StockQuote = {
      customer: "0x0000000000000000000000000000000000000001",
      stockId: stockIdOf("AAPL"),
      product: 2,
      direction: 1,
      quantity: 1n,
      lowerStrike: 2n,
      upperStrike: 3n,
      deposit: 4n,
      fee: 5n,
      partnerMarkup: 0n,
      partnerId: `0x${"0".repeat(64)}`,
      eventTime: 0n,
      maturity: 6n,
      expiry: 7n,
      nonce: 8n,
    };
    expect(quoteFromJson(JSON.parse(JSON.stringify(quoteToJson(q))))).toEqual(q);
    expect(stockById(stockIdOf("NVDA"))?.symbol).toBe("NVDA");
  });
});
