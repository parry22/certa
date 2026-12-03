import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { SimClock, createAdapters } from "@certa/adapters";
import { WAD, mul, parseWad, priceLock } from "@certa/pricing-model";
import {
  DEPOSIT_LOW_FIRE_PERCENT,
  DEPOSIT_LOW_REARM_PERCENT,
  MemoryParamsStore,
  defaultParams,
  depositAlarm,
  markToMarket,
  type MarkDeps,
  type MarkableLock,
} from "./index.js";

const config = loadConfig(
  { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" },
  { localDeploymentsFile: null },
);
const T0 = new Date("2026-12-02T12:00:00Z");
const DAY_MS = 86_400_000;
const SPOT = parseWad("0.918"); // MOCK_BASE_RATES, both mock feeds
const N = 10_000_000_000n; // $10,000
const MATURITY = new Date(T0.getTime() + 30 * DAY_MS);

function deps(steps: string[] = [], elapsedMs = 10 * DAY_MS): MarkDeps {
  const clock = new SimClock(T0);
  const { priceFeeds } = createAdapters(config, { clock, scenario: steps });
  clock.advance(elapsedMs);
  return { config, clock, priceFeeds, params: new MemoryParamsStore(defaultParams(config)) };
}

function fairForward(spot: bigint, remainingSeconds: number): bigint {
  const m = config.pricing.model;
  return priceLock(
    { side: "sell_base", notionalMinor: 1n, tenorSeconds: BigInt(remainingSeconds) },
    { spot, volatility: 0n, depthMinor: 1n, netExposureMinor: 0n },
    {
      rateBase: parseWad(m.rateBase),
      rateQuote: parseWad(m.rateQuote),
      venueFee: 0n,
      slippageAtDepth: 0n,
      fundingPerYear: 0n,
      bufferK: 0n,
      feeBps: 0n,
      depositBps: 0n,
    },
  ).forward;
}

const F_TODAY = fairForward(SPOT, 20 * 86_400); // forward at T0 + 10 days, spot unchanged

function lockAt(side: "sell_base" | "buy_base", f: bigint): MarkableLock {
  const quoteLeg = side === "sell_base" ? mul(N, f, "floor") : mul(N, f, "ceil");
  return {
    pair: "USDC/EURC",
    side,
    deliverAmount: side === "sell_base" ? N : quoteLeg,
    receiveAmount: side === "sell_base" ? quoteLeg : N,
    usdcNotional: N,
    maturity: MATURITY,
  };
}

/** The customer's loss against forward f, USDC minor units, rounded up (toward a warning). */
function customerLossAt(lock: MarkableLock, f: bigint): bigint {
  const num =
    lock.side === "sell_base"
      ? lock.deliverAmount * f - lock.receiveAmount * WAD
      : lock.deliverAmount * WAD - lock.receiveAmount * f;
  // Ceiling division for either sign: bigint division truncates toward zero.
  return num > 0n ? (num + f - 1n) / f : num / f;
}

describe("mark-to-market of a lock against today's forward", () => {
  it("is about zero when the forward has not moved", async () => {
    for (const side of ["sell_base", "buy_base"] as const) {
      const m = await markToMarket(deps(), lockAt(side, F_TODAY));
      expect(m.forward).toBe(F_TODAY);
      // The lock was rounded against the customer by under one unit of the quote leg.
      expect(m.customerLoss).toBeGreaterThanOrEqual(0n);
      expect(m.customerLoss).toBeLessThanOrEqual(1n);
    }
  });

  it("shows a loss when the market moved against the customer", async () => {
    // sell_base: the customer receives EURC; EURC per USDC rises 3%, so the market now gives
    // more EURC for the same dollars than the lock does.
    const sell = lockAt("sell_base", F_TODAY);
    const fSell = fairForward((SPOT * 10_300n) / 10_000n, 20 * 86_400);
    const a = await markToMarket(deps(["USDC/EURC +3% at hour 1"]), sell);
    expect(a.forward).toBe(fSell);
    expect(a.customerLoss).toBe(customerLossAt(sell, fSell));
    expect(a.customerLoss).toBeGreaterThan(285_000_000n);
    expect(a.customerLoss).toBeLessThan(300_000_000n);

    // buy_base: the customer delivers EURC; EURC per USDC falls 3%, so the same EURC now buys
    // more dollars than the lock gives.
    const buy = lockAt("buy_base", F_TODAY);
    const fBuy = fairForward((SPOT * 9_700n) / 10_000n, 20 * 86_400);
    const b = await markToMarket(deps(["USDC/EURC -3% at hour 1"]), buy);
    expect(b.customerLoss).toBe(customerLossAt(buy, fBuy));
    expect(b.customerLoss).toBeGreaterThan(295_000_000n);
    expect(b.customerLoss).toBeLessThan(315_000_000n);
  });

  it("is negative (a gain) when the market moved in the customer's favour", async () => {
    const sell = lockAt("sell_base", F_TODAY);
    const fSell = fairForward((SPOT * 9_900n) / 10_000n, 20 * 86_400);
    const a = await markToMarket(deps(["USDC/EURC -1% at hour 1"]), sell);
    expect(a.customerLoss).toBe(customerLossAt(sell, fSell));
    expect(a.customerLoss).toBeLessThan(-95_000_000n);
  });

  it("marks at spot once the lock has reached maturity", async () => {
    const lock = lockAt("sell_base", F_TODAY);
    const m = await markToMarket(deps([], 31 * DAY_MS), lock);
    // One second of carry at most: the forward is the spot to 18 decimals' rounding.
    const gap = m.forward > SPOT ? m.forward - SPOT : SPOT - m.forward;
    expect(gap).toBeLessThan(10n ** 9n);
    expect(m.remainingSeconds).toBe(0);
  });
});

describe("deposit-low alarm", () => {
  const deposit = 500_000_000n; // $500

  it("uses 80% to fire and 60% to re-arm", () => {
    expect(DEPOSIT_LOW_FIRE_PERCENT).toBe(80n);
    expect(DEPOSIT_LOW_REARM_PERCENT).toBe(60n);
  });

  it("fires once at 80% of the deposit and stays quiet until re-armed below 60%", () => {
    expect(depositAlarm(399_999_999n, deposit, true)).toBe("none");
    expect(depositAlarm(400_000_000n, deposit, true)).toBe("fire");
    // Already fired: no repeat while the loss stays high, or dips only a little.
    expect(depositAlarm(450_000_000n, deposit, false)).toBe("none");
    expect(depositAlarm(300_000_000n, deposit, false)).toBe("none");
    expect(depositAlarm(299_999_999n, deposit, false)).toBe("rearm");
    // Re-armed below 60%: an armed lock under 80% does nothing.
    expect(depositAlarm(299_999_999n, deposit, true)).toBe("none");
    expect(depositAlarm(-1_000n, deposit, true)).toBe("none");
  });

  it("never fires on a lock without a deposit", () => {
    expect(depositAlarm(1_000_000n, 0n, true)).toBe("none");
  });
});
