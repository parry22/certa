import { describe, expect, it } from "vitest";
import { hashTypedData, recoverTypedDataAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadConfig } from "@certa/config";
import { MockVenue, SimClock, createAdapters } from "@certa/adapters";
import { parseMoney } from "@certa/money";
import { WAD, div, mul, parseWad, priceLock } from "@certa/pricing-model";
import {
  CANCEL_QUOTE_TTL_SECONDS,
  CANCEL_QUOTE_TYPES,
  MemoryParamsStore,
  MemoryQuoteStore,
  MemoryRateLimiter,
  MemoryRiskReader,
  Refusal,
  createSigner,
  defaultParams,
  priceCancel,
  quoteDomain,
  type CancelDeps,
  type CancellableLock,
} from "./index.js";

const config = loadConfig(
  { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" },
  { localDeploymentsFile: null },
);
const LOCK_MANAGER = "0xC02E072328C2469Dee00E07AF5585E76322bd2b4" as Address;
// Anvil's public test key 0; never holds value.
const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const PRICER = privateKeyToAccount(KEY).address;
const T0 = new Date("2026-12-02T12:00:00Z");
const DAY_MS = 86_400_000;
const SPOT = parseWad("0.918"); // MOCK_BASE_RATES, both mock feeds
const N = 10_000_000_000n; // $10,000
const MATURITY = new Date(T0.getTime() + 30 * DAY_MS);

/** Engine deps with the clock already moved `elapsedMs` past T0 (scenario steps count from T0). */
function deps(steps: string[] = [], elapsedMs = 10 * DAY_MS): CancelDeps & { clock: SimClock } {
  const clock = new SimClock(T0);
  const { priceFeeds, scenario } = createAdapters(config, { clock, scenario: steps });
  clock.advance(elapsedMs);
  return {
    config,
    clock,
    priceFeeds,
    venue: new MockVenue(scenario, priceFeeds[0]!, { depth: parseMoney("2000000", "USDC") }),
    risk: new MemoryRiskReader(config),
    signer: createSigner(KEY, config.chain.id, LOCK_MANAGER),
    limiter: new MemoryRateLimiter(1000),
    params: new MemoryParamsStore(defaultParams(config)),
    quotes: new MemoryQuoteStore(),
  };
}

/** The fair forward (no hedge cost or buffer), from the pricing model the engine uses. */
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

/** Venue fee 2 bp + slippage 10 bp × ($10,000 / $2,000,000) = 2.05 bp of $10,000 = $2.05. */
const UNWIND_10K = 2_050_000n;

const F_STRIKE = fairForward(SPOT, 30 * 86_400); // forward when struck, at T0
const F_TODAY = fairForward(SPOT, 20 * 86_400); // forward at T0 + 10 days, spot unchanged

/** A lock struck at the fair forward `f` (pool-neutral: rounded against the customer). */
function lockAt(side: "sell_base" | "buy_base", f: bigint, over: Partial<CancellableLock> = {}) {
  const quoteLeg = side === "sell_base" ? mul(N, f, "floor") : mul(N, f, "ceil");
  return {
    onchainId: 7n,
    pair: "USDC/EURC" as const,
    side,
    deliverAmount: side === "sell_base" ? N : quoteLeg,
    receiveAmount: side === "sell_base" ? quoteLeg : N,
    usdcNotional: N,
    deposit: 500_000_000n, // 5% of $10,000
    maturity: MATURITY,
    status: "active",
    ...over,
  } satisfies CancellableLock;
}

/** Pool loss in USDC minor units for the locked terms against forward `f`, rounded up, floored at 0. */
function poolLossAt(lock: CancellableLock, f: bigint): bigint {
  const num =
    lock.side === "sell_base"
      ? lock.receiveAmount * WAD - lock.deliverAmount * f
      : lock.receiveAmount * f - lock.deliverAmount * WAD;
  return num > 0n ? div(num, f, "ceil") : 0n;
}

describe("early cancellation price (P6)", () => {
  it("costs only the hedge unwind when cancelled at the forward it was struck at", async () => {
    for (const side of ["sell_base", "buy_base"] as const) {
      const c = await priceCancel(deps(), lockAt(side, F_TODAY));
      expect(c.poolLoss).toBe(0n);
      expect(c.unwindCost).toBe(UNWIND_10K);
      expect(c.cost).toBe(UNWIND_10K);
      expect(BigInt(c.components.forwardScaled!)).toBe(F_TODAY);
    }
  });

  it("charges the pool's loss on top when the market moved in the customer's favour", async () => {
    // sell_base: the customer receives EURC; EURC per USDC falls 1%, so the locked amount
    // is worth more than today's forward gives.
    const sell = lockAt("sell_base", F_STRIKE);
    const fSell = fairForward((SPOT * 9_900n) / 10_000n, 20 * 86_400);
    const a = await priceCancel(deps(["USDC/EURC -1% at hour 1"]), sell);
    const lossSell = poolLossAt(sell, fSell);
    expect(a.poolLoss).toBe(lossSell);
    expect(a.cost).toBe(lossSell + UNWIND_10K);
    // About 1% of $10,000, give or take the carry of the 10 days that passed.
    expect(lossSell).toBeGreaterThan(95_000_000n);
    expect(lossSell).toBeLessThan(105_000_000n);

    // buy_base: the customer delivers EURC for USDC; EURC per USDC rises 1%.
    const buy = lockAt("buy_base", F_STRIKE);
    const fBuy = fairForward((SPOT * 10_100n) / 10_000n, 20 * 86_400);
    const b = await priceCancel(deps(["USDC/EURC +1% at hour 1"]), buy);
    const lossBuy = poolLossAt(buy, fBuy);
    expect(b.poolLoss).toBe(lossBuy);
    expect(b.cost).toBe(lossBuy + UNWIND_10K);
    expect(lossBuy).toBeGreaterThan(95_000_000n);
    expect(lossBuy).toBeLessThan(105_000_000n);
  });

  it("never gives a negative pool-loss part when the market moved against the customer", async () => {
    const sell = await priceCancel(
      deps(["USDC/EURC +3% at hour 1"]),
      lockAt("sell_base", F_STRIKE),
    );
    expect(sell.poolLoss).toBe(0n);
    expect(sell.cost).toBe(UNWIND_10K);
    expect(sell.components.poolGainForgone).not.toBe("0");

    const buy = await priceCancel(deps(["USDC/EURC -3% at hour 1"]), lockAt("buy_base", F_STRIKE));
    expect(buy.poolLoss).toBe(0n);
    expect(buy.cost).toBe(UNWIND_10K);
  });

  it("takes the cost from the deposit first and the rest from the customer", async () => {
    const d = deps(["USDC/EURC -1% at hour 1"]);
    const small = await priceCancel(d, lockAt("sell_base", F_STRIKE, { deposit: 50_000_000n }));
    expect(small.cost).toBeGreaterThan(50_000_000n);
    expect(small.fromDeposit).toBe(50_000_000n);
    expect(small.fromCustomer).toBe(small.cost - 50_000_000n);
    expect(small.refund).toBe(0n);

    const big = await priceCancel(d, lockAt("sell_base", F_STRIKE));
    expect(big.cost).toBeLessThan(500_000_000n);
    expect(big.fromDeposit).toBe(big.cost);
    expect(big.fromCustomer).toBe(0n);
    expect(big.refund).toBe(500_000_000n - big.cost);
    expect(big.fromDeposit + big.refund).toBe(500_000_000n);
  });

  it("rounds every part up to a whole USDC minor unit", async () => {
    // $1.000001: venue fee 2 bp + slippage ceil(10 bp × 1000001 / 2e12) = 200.0002005…
    // minor units of unwind cost, which must round to 201, never 200.
    const n = 1_000_001n;
    const lock = {
      ...lockAt("sell_base", F_TODAY),
      deliverAmount: n,
      receiveAmount: mul(n, F_TODAY, "floor"),
      usdcNotional: n,
    };
    const c = await priceCancel(deps(), lock);
    expect(c.unwindCost).toBe(201n);
    expect(c.cost).toBe(201n);

    // One EURC minor unit more than the fair amount is a pool loss under one USDC minor unit
    // after conversion: it still costs at least one, never zero.
    const over = { ...lock, receiveAmount: lock.receiveAmount + 1n };
    const o = await priceCancel(deps(), over);
    expect(o.poolLoss).toBeGreaterThanOrEqual(1n);
    expect(o.poolLoss).toBe(poolLossAt(over, F_TODAY));
    expect(o.cost).toBe(o.poolLoss + 201n);
  });

  it("expires 30 seconds after now", async () => {
    const d = deps();
    const c = await priceCancel(d, lockAt("sell_base", F_TODAY));
    expect(CANCEL_QUOTE_TTL_SECONDS).toBe(30);
    expect(c.expiry.getTime()).toBe(d.clock.now().getTime() + 30_000);
    expect(c.message.expiry).toBe(BigInt(Math.floor(d.clock.now().getTime() / 1000) + 30));
  });

  it("is signed by the PRICER key over the contract's CancelQuote type and Quote domain", async () => {
    const c = await priceCancel(deps(), lockAt("sell_base", F_TODAY));
    const domain = quoteDomain(config.chain.id, LOCK_MANAGER);
    const typed = {
      domain,
      types: CANCEL_QUOTE_TYPES,
      primaryType: "CancelQuote" as const,
      message: { lockId: 7n, cost: c.cost, expiry: c.message.expiry, nonce: c.nonce },
    };
    expect(c.message).toEqual(typed.message);
    expect(await recoverTypedDataAddress({ ...typed, signature: c.signature })).toBe(PRICER);
    expect(c.signer).toBe(PRICER);
    expect(c.digest).toBe(hashTypedData(typed));
    // LockManager.CANCEL_TYPEHASH's type string, field for field.
    const encoded = `CancelQuote(${CANCEL_QUOTE_TYPES.CancelQuote.map((f) => `${f.type} ${f.name}`).join(",")})`;
    expect(encoded).toBe("CancelQuote(uint256 lockId,uint256 cost,uint64 expiry,uint256 nonce)");
  });

  it("uses a fresh nonce each time", async () => {
    const d = deps();
    const a = await priceCancel(d, lockAt("sell_base", F_TODAY));
    const b = await priceCancel(d, lockAt("sell_base", F_TODAY));
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.cost).toBe(b.cost);
  });

  it("refuses at or after maturity, in plain words", async () => {
    const atMaturity = deps([], 30 * DAY_MS);
    const p = priceCancel(atMaturity, lockAt("sell_base", F_TODAY));
    await expect(p).rejects.toBeInstanceOf(Refusal);
    await expect(p).rejects.toMatchObject({ code: "WRONG_STATE", status: 409 });
    await expect(p).rejects.toThrow(/reached maturity/);
    await expect(
      priceCancel(deps([], 31 * DAY_MS), lockAt("sell_base", F_TODAY)),
    ).rejects.toMatchObject({ code: "WRONG_STATE" });
  });

  it("refuses a lock that is not active", async () => {
    for (const status of ["settled", "cancelled", "defaulted", "pending"]) {
      const p = priceCancel(deps(), lockAt("sell_base", F_TODAY, { status }));
      await expect(p).rejects.toMatchObject({ code: "WRONG_STATE", status: 409 });
      await expect(p).rejects.toThrow(/not active/);
    }
  });

  it("refuses when a price feed is stale or the feeds disagree", async () => {
    const stale = deps(["feed chainlink stale at hour 1"]);
    await expect(priceCancel(stale, lockAt("sell_base", F_TODAY))).rejects.toMatchObject({
      code: "STALE_PRICE",
    });
    const skew = deps(["feed stablefx skew +0.5% at hour 1"]);
    await expect(priceCancel(skew, lockAt("sell_base", F_TODAY))).rejects.toMatchObject({
      code: "FEEDS_DISAGREE",
    });
  });

  it("refuses when the hedge venue cannot absorb the unwind", async () => {
    const huge = 3_000_000_000_000n; // $3M against $2M depth
    const lock = {
      ...lockAt("sell_base", F_TODAY),
      deliverAmount: huge,
      receiveAmount: mul(huge, F_TODAY, "floor"),
      usdcNotional: huge,
    };
    await expect(priceCancel(deps(), lock)).rejects.toMatchObject({
      code: "INSUFFICIENT_LIQUIDITY",
    });
  });
});
