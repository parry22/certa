import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BP,
  DEFAULT_PARAMS,
  PricingError,
  WAD,
  bps,
  div,
  formatWad,
  isqrt,
  parseWad,
  priceLock,
  reducesExposure,
  signedBps,
  signedDiv,
  signedMul,
  sqrtWad,
  type PricingParams,
  type Side,
} from "./index.js";

const minor = (s: string) => {
  const [w = "0", f = ""] = s.split(".");
  return BigInt(w) * 1_000_000n + BigInt(f.padEnd(6, "0").slice(0, 6));
};

interface Row {
  [k: string]: string;
}
function readExamples(): Row[] {
  const text = readFileSync(new URL("../examples/examples.csv", import.meta.url), "utf8").trim();
  const [head, ...lines] = text.split(/\r?\n/);
  const cols = head!.split(",");
  return lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i]!, v])));
}

describe("the hand-worked examples (examples/examples.csv): 20 from the brief, 2 at the on-chain caps, 2 with venue funding", () => {
  const rows = readExamples();
  it("has 24 rows", () => expect(rows).toHaveLength(24));

  for (const r of rows) {
    it(r.name!, () => {
      const params: PricingParams = {
        ...DEFAULT_PARAMS,
        feeBps: BigInt(r.fee_bps!),
        depositBps: BigInt(r.deposit_bps!),
        fundingPerYear: signedBps(r.funding_bps_per_year!),
      };
      const out = priceLock(
        {
          side: r.side as Side,
          notionalMinor: minor(r.notional_usdc!),
          tenorSeconds: BigInt(r.tenor_seconds!),
          markupPercent: parseWad(r.markup_percent!),
        },
        {
          spot: parseWad(r.spot!),
          volatility: parseWad(r.volatility!),
          depthMinor: minor(r.depth_usdc!),
          netExposureMinor:
            (r.net_exposure_usdc!.startsWith("-") ? -1n : 1n) *
            minor(r.net_exposure_usdc!.replace("-", "")),
        },
        params,
      );
      // Exact decimal reference vs integer engine: intermediate 18-decimal rounding may move the
      // rate by a few units of 1e-18 and an amount by at most one minor unit, never more.
      const rate = parseWad(r.rate!);
      const d = out.rate > rate ? out.rate - rate : rate - out.rate;
      expect(d).toBeLessThanOrEqual(10n);
      const near = (a: bigint, b: bigint) => expect(a > b ? a - b : b - a).toBeLessThanOrEqual(1n);
      near(out.deliverMinor, minor(r.deliver!));
      near(out.receiveMinor, minor(r.receive!));
      expect(out.feeMinor).toBe(minor(r.fee!));
      expect(out.depositMinor).toBe(minor(r.deposit!));
      expect(out.markupMinor).toBe(minor(r.markup!));
      expect(String(out.reducesExposure)).toBe(r.reduces_exposure!.toLowerCase());
      // Signed: funding net of the forward points can make the hedge cost negative.
      expect(Number(formatWad(out.hedgeCost * 10_000n, 6))).toBeCloseTo(Number(r.hedge_bps!), 5);
    });
  }
});

const base = {
  spot: parseWad("0.916842"),
  volatility: parseWad("0.07"),
  depthMinor: minor("2000000"),
  netExposureMinor: 0n,
};

describe("priceLock rules", () => {
  it("always rounds against the customer and the contract accepts the amounts", () => {
    for (const side of ["sell_base", "buy_base"] as const) {
      const out = priceLock(
        { side, notionalMinor: minor("12345.67"), tenorSeconds: 30n * 86400n },
        base,
        DEFAULT_PARAMS,
      );
      const quoteLeg = side === "sell_base" ? out.receiveMinor : out.deliverMinor;
      const exact = (minor("12345.67") * out.rate) / WAD; // LockManager's check: floor(base × rate)
      expect(quoteLeg - exact).toBeLessThanOrEqual(1n);
      expect(exact - quoteLeg).toBeLessThanOrEqual(1n);
      if (side === "sell_base") expect(out.rate).toBeLessThan(out.forward);
      else expect(out.rate).toBeGreaterThan(out.forward);
    }
  });

  it("prices the forward below spot when euro rates are below dollar rates", () => {
    const out = priceLock(
      { side: "sell_base", notionalMinor: minor("1000"), tenorSeconds: 365n * 86400n },
      base,
      DEFAULT_PARAMS,
    );
    expect(out.forward).toBeLessThan(base.spot);
  });

  it("charges a smaller buffer for a lock that reduces net exposure", () => {
    const req = {
      side: "sell_base" as const,
      notionalMinor: minor("10000"),
      tenorSeconds: 30n * 86400n,
    };
    const adds = priceLock(req, { ...base, netExposureMinor: minor("50000") }, DEFAULT_PARAMS);
    const reduces = priceLock(req, { ...base, netExposureMinor: -minor("50000") }, DEFAULT_PARAMS);
    expect(reduces.buffer * 2n - adds.buffer).toBeLessThanOrEqual(1n);
    expect(reduces.receiveMinor).toBeGreaterThan(adds.receiveMinor);
  });

  it("refuses amounts the venue cannot absorb, and invalid requests", () => {
    expect(() =>
      priceLock(
        { side: "sell_base", notionalMinor: minor("3000000"), tenorSeconds: 3600n },
        base,
        DEFAULT_PARAMS,
      ),
    ).toThrow(PricingError);
    for (const bad of [
      { side: "sell_base" as const, notionalMinor: 0n, tenorSeconds: 3600n },
      { side: "sell_base" as const, notionalMinor: 1n, tenorSeconds: 0n },
      {
        side: "sell_base" as const,
        notionalMinor: 1n,
        tenorSeconds: 3600n,
        markupPercent: parseWad("5.01"),
      },
    ]) {
      expect(() => priceLock(bad, base, DEFAULT_PARAMS)).toThrow(PricingError);
    }
    expect(() =>
      priceLock(
        { side: "sell_base", notionalMinor: 1n, tenorSeconds: 3600n },
        { ...base, spot: 0n },
        DEFAULT_PARAMS,
      ),
    ).toThrow(PricingError);
    expect(() =>
      priceLock({ side: "sell_base", notionalMinor: 1n, tenorSeconds: 3600n }, base, {
        ...DEFAULT_PARAMS,
        venueFee: WAD,
      }),
    ).toThrow(/costs exceed/);
  });

  it("prices off what the perp hedge locks: the rate leaves fees, slippage and buffer at any tenor", () => {
    // Decision 2026-12-04: a hedge struck at spot that pays funding φ locks H = S / (1 ± φt). The
    // quote charges funding net of the forward points, so N·(1 − R/H) (sell) or N·(R/H − 1)
    // (buy) is the venue fee twice, the slippage and the buffer, whatever the carry.
    for (const side of ["sell_base", "buy_base"] as const) {
      for (const days of [1n, 30n, 180n, 365n]) {
        for (const fundingBps of [0, 150, -150, 400]) {
          const out = priceLock(
            { side, notionalMinor: minor("50000"), tenorSeconds: days * 86400n },
            base,
            { ...DEFAULT_PARAMS, fundingPerYear: signedBps(fundingBps) },
          );
          const kept =
            side === "sell_base"
              ? WAD - div(out.rate * WAD, out.hedgeForward, "halfEven")
              : div(out.rate * WAD, out.hedgeForward, "halfEven") - WAD;
          const meant = 2n * DEFAULT_PARAMS.venueFee + out.slippage + out.buffer;
          // Exact but for rounding to 18 decimals.
          const gap = kept > meant ? kept - meant : meant - kept;
          expect(gap, `${side} ${days}d funding ${fundingBps}`).toBeLessThan(10n ** 6n);
          // Reported the old way too: rate = F × (1 ∓ (hedge cost + buffer)).
          expect(out.hedgeCost - out.funding - out.slippage).toBe(2n * DEFAULT_PARAMS.venueFee);
        }
      }
    }
  });

  it("charges the venue fee for both the hedge's fills", () => {
    const out = priceLock(
      { side: "sell_base", notionalMinor: minor("1000"), tenorSeconds: 3600n },
      base,
      DEFAULT_PARAMS,
    );
    expect(out.hedgeCost - out.funding - out.slippage).toBe(2n * DEFAULT_PARAMS.venueFee);
  });

  it("reducesExposure", () => {
    expect(reducesExposure("sell_base", 10n, -20n)).toBe(true);
    expect(reducesExposure("sell_base", 50n, -20n)).toBe(false);
    expect(reducesExposure("buy_base", 10n, 20n)).toBe(true);
    expect(reducesExposure("buy_base", 10n, 0n)).toBe(false);
  });
});

describe("fixed point", () => {
  it("div rounds in every mode", () => {
    expect(div(7n, 2n, "floor")).toBe(3n);
    expect(div(7n, 2n, "ceil")).toBe(4n);
    expect(div(7n, 2n, "halfUp")).toBe(4n);
    expect(div(5n, 2n, "halfEven")).toBe(2n);
    expect(div(7n, 2n, "halfEven")).toBe(4n);
    expect(div(8n, 2n, "ceil")).toBe(4n);
    expect(() => div(1n, 0n, "floor")).toThrow();
    expect(() => div(-1n, 2n, "floor")).toThrow();
  });
  it("isqrt and sqrtWad are exact floors", () => {
    for (const n of [0n, 1n, 2n, 3n, 4n, 99n, 100n, 10n ** 36n, 10n ** 36n + 12345n]) {
      const r = isqrt(n);
      expect(r * r <= n && (r + 1n) * (r + 1n) > n).toBe(true);
    }
    expect(sqrtWad(4n * WAD)).toBe(2n * WAD);
    expect(() => isqrt(-1n)).toThrow();
  });
  it("parses and formats decimals", () => {
    expect(parseWad("0.0403")).toBe(403n * BP);
    expect(bps(2)).toBe(2n * BP);
    expect(formatWad(parseWad("1.5"))).toBe("1.5");
    expect(formatWad(-WAD, 2)).toBe("-1");
    expect(() => parseWad("-1")).toThrow();
    expect(() => parseWad("1e5")).toThrow();
    expect(signedBps(-150)).toBe(-150n * BP);
    expect(signedBps("0.5")).toBe(BP / 2n);
  });
  it("signed division rounds toward −∞ (floor) and +∞ (ceil)", () => {
    expect(signedDiv(-7n, 2n, "floor")).toBe(-4n);
    expect(signedDiv(-7n, 2n, "ceil")).toBe(-3n);
    expect(signedDiv(7n, 2n, "ceil")).toBe(4n);
    expect(signedMul(-WAD, 3n, "floor")).toBe(-3n);
  });
});

describe("window locks (2026-12-04): the worst forward across the window", () => {
  const mkt = {
    spot: parseWad("0.918"),
    volatility: parseWad("0.08"),
    depthMinor: 10_000_000_000_000n,
    netExposureMinor: 0n,
  };
  const DAY = 86_400n;
  const req = (side: Side, windowStartSeconds?: bigint) => ({
    side,
    notionalMinor: 10_000_000_000n,
    tenorSeconds: 90n * DAY,
    ...(windowStartSeconds === undefined ? {} : { windowStartSeconds }),
  });
  // The hedge earns funding (negative φ): what it locks improves with time for a seller of
  // USDC and worsens for a buyer, so the window start is the worse end for both.
  const earns = { ...DEFAULT_PARAMS, fundingPerYear: -parseWad("0.02") };
  // The hedge pays funding: maturity is the worse end for both.
  const pays = { ...DEFAULT_PARAMS, fundingPerYear: parseWad("0.02") };

  it("no funding: H is spot at both ends, so the rate is the plain lock's; F names the end", () => {
    for (const side of ["sell_base", "buy_base"] as const) {
      const plain = priceLock(req(side), mkt, DEFAULT_PARAMS);
      const window = priceLock(req(side, 30n * DAY), mkt, DEFAULT_PARAMS);
      expect(window.window!.hedgeForwardAtStart).toBe(window.window!.hedgeForwardAtMaturity);
      expect(window.rate).toBe(plain.rate);
    }
    // USD rates above EUR rates: F falls with t; the seller's worse F is at maturity.
    const sell = priceLock(req("sell_base", 30n * DAY), mkt, DEFAULT_PARAMS);
    expect(sell.window!.forwardAtStart > sell.window!.forwardAtMaturity).toBe(true);
    expect(sell.window!.worstEnd).toBe("maturity");
    expect(sell.forward).toBe(sell.window!.forwardAtMaturity);
    const buy = priceLock(req("buy_base", 30n * DAY), mkt, DEFAULT_PARAMS);
    expect(buy.window!.worstEnd).toBe("window_start");
    expect(buy.forward).toBe(buy.window!.forwardAtStart);
  });

  it("the hedge earns funding: the rate is built on H(windowStart), never better than the plain lock", () => {
    const sellPlain = priceLock(req("sell_base"), mkt, earns);
    const sell = priceLock(req("sell_base", 30n * DAY), mkt, earns);
    expect(sell.window!.worstEnd).toBe("window_start");
    expect(sell.hedgeForward).toBe(sell.window!.hedgeForwardAtStart);
    expect(sell.forward).toBe(sell.window!.forwardAtStart);
    expect(sell.rate < sellPlain.rate).toBe(true);
    expect(sell.receiveMinor < sellPlain.receiveMinor).toBe(true);
    const buyPlain = priceLock(req("buy_base"), mkt, earns);
    const buy = priceLock(req("buy_base", 30n * DAY), mkt, earns);
    expect(buy.window!.worstEnd).toBe("window_start");
    expect(buy.rate > buyPlain.rate).toBe(true);
    expect(buy.deliverMinor > buyPlain.deliverMinor).toBe(true);
    // A window open from now: H(0) and F(0) are spot.
    const fromNow = priceLock(req("buy_base", 0n), mkt, earns);
    expect(fromNow.window!.hedgeForwardAtStart).toBe(mkt.spot);
    expect(fromNow.window!.forwardAtStart).toBe(mkt.spot);
    expect(fromNow.hedgeForward).toBe(mkt.spot);
  });

  it("the hedge pays funding: maturity is the worse end, so the window costs nothing extra", () => {
    for (const side of ["sell_base", "buy_base"] as const) {
      const plain = priceLock(req(side), mkt, pays);
      const window = priceLock(req(side, 30n * DAY), mkt, pays);
      expect(window.window!.worstEnd).toBe("maturity");
      expect(window.rate).toBe(plain.rate);
      expect(window.hedgeCost).toBe(plain.hedgeCost);
    }
  });

  it("with EUR rates above USD rates the fair-forward ends swap (no funding)", () => {
    const p = { ...DEFAULT_PARAMS, rateBase: parseWad("0.01"), rateQuote: parseWad("0.04") };
    const sell = priceLock(req("sell_base", 30n * DAY), mkt, p);
    expect(sell.forward).toBe(sell.window!.forwardAtStart);
    const buy = priceLock(req("buy_base", 30n * DAY), mkt, p);
    expect(buy.forward).toBe(buy.window!.forwardAtMaturity);
  });

  it("the round-trip venue fee and the hedge cost read against F at the chosen end", () => {
    const w = priceLock(req("buy_base", 30n * DAY), mkt, earns);
    const costs = 2n * earns.venueFee + w.slippage;
    expect(w.hedgeCost).toBe(costs + w.funding);
    expect(w.adjustment).toBe(w.hedgeCost + w.buffer);
  });

  it("the fee, deposit and buffer are those of the full notional and tenor", () => {
    const plain = priceLock(req("sell_base"), mkt, DEFAULT_PARAMS);
    const window = priceLock(req("sell_base", 45n * DAY), mkt, DEFAULT_PARAMS);
    expect(window.feeMinor).toBe(plain.feeMinor);
    expect(window.depositMinor).toBe(plain.depositMinor);
    expect(window.buffer).toBe(plain.buffer);
  });

  it("refuses a window that opens at or after maturity", () => {
    expect(() => priceLock(req("sell_base", 90n * DAY), mkt, DEFAULT_PARAMS)).toThrow(PricingError);
    expect(() => priceLock(req("sell_base", -1n), mkt, DEFAULT_PARAMS)).toThrow(PricingError);
  });
});
