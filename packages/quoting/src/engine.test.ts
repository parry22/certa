import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { loadConfig } from "@certa/config";
import { MockVenue, SimClock, createAdapters } from "@certa/adapters";
import { parseMoney } from "@certa/money";
import {
  MemoryParamsStore,
  MemoryQuoteStore,
  MemoryRateLimiter,
  MemoryRiskReader,
  Refusal,
  createQuote,
  createSigner,
  defaultParams,
  hashKey,
  indicativeRates,
  type EngineDeps,
} from "./index.js";

const config = loadConfig(
  { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" },
  { localDeploymentsFile: null },
);
const LOCK_MANAGER = "0xC02E072328C2469Dee00E07AF5585E76322bd2b4" as Address;
// Anvil's public test key 0; never holds value.
const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const CUSTOMER = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";
const T0 = new Date("2026-12-02T12:00:00Z");

function deps(perMinute = 1000): EngineDeps & { quotes: MemoryQuoteStore } {
  const clock = new SimClock(T0);
  const { priceFeeds, scenario } = createAdapters(config, { clock, scenario: [] });
  return {
    config,
    clock,
    priceFeeds,
    venue: new MockVenue(scenario, priceFeeds[0]!, { depth: parseMoney("2000000", "USDC") }),
    risk: new MemoryRiskReader(config),
    signer: createSigner(KEY, config.chain.id, LOCK_MANAGER),
    limiter: new MemoryRateLimiter(perMinute),
    params: new MemoryParamsStore(defaultParams(config)),
    quotes: new MemoryQuoteStore(),
  };
}

const body = {
  pair: "USDC/EURC",
  side: "sell_base",
  usdcNotional: "10000000000",
  tenorSeconds: 30 * 86400,
  customer: CUSTOMER,
};

const owner = (customerId: string) => ({
  organisationId: "11111111-1111-4111-8111-111111111111",
  customerId,
  mode: "test" as const,
  caller: "api_key:k1",
});

describe("quotes for an organisation's customer (/v1)", () => {
  it("records the organisation, customer and mode on the stored quote", async () => {
    const d = deps();
    const q = await createQuote(d, "unused", body, owner("c-1"));
    const stored = d.quotes.quotes.get(q.quoteId)!;
    expect(stored).toMatchObject({
      organisationId: "11111111-1111-4111-8111-111111111111",
      customerId: "c-1",
      mode: "test",
      apiKeyHash: hashKey("api_key:k1"),
    });
  });

  it("caps quotes per customer, not per caller, at the same per-minute figure", async () => {
    const d = deps(2);
    await createQuote(d, "unused", body, owner("c-1"));
    await createQuote(d, "unused", body, owner("c-1"));
    const third = createQuote(d, "unused", body, owner("c-1"));
    await expect(third).rejects.toBeInstanceOf(Refusal);
    await expect(third).rejects.toMatchObject({ code: "RATE_LIMITED", status: 429 });
    await expect(third).rejects.toThrow(/a minute per customer/);
    // Another customer of the same caller is not held back.
    await expect(createQuote(d, "unused", body, owner("c-2"))).resolves.toBeDefined();
  });

  it("prices without an owner exactly as before (pricing service)", async () => {
    const a = await createQuote(deps(), "k", body);
    const b = await createQuote(deps(), "k", body, owner("c-1"));
    for (const f of ["rate", "deliverAmount", "receiveAmount", "fee", "deposit"] as const) {
      expect(b[f]).toEqual(a[f]);
    }
  });
});

describe("indicative rates", () => {
  it("prices each tenor like a quote, without signing, storing or a limit check", async () => {
    const d = deps(1);
    const r = await indicativeRates(d, {
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: 10_000_000_000n,
      tenorsSeconds: [7 * 86400, 30 * 86400],
    });
    expect(r.rates).toHaveLength(2);
    expect(d.quotes.quotes.size).toBe(0);
    // A firm quote for the same tenor, priced the same moment, has the same economics.
    const q = await createQuote(d, "k", body);
    const thirty = r.rates[1]!;
    expect(thirty.tenorSeconds).toBe(30 * 86400);
    expect(thirty.fee).toBe(BigInt(q.fee.amount));
    expect(thirty.deposit).toBe(BigInt(q.deposit));
    // The quote's maturity is 30 days after its 30-second expiry, so its forward runs 30 s
    // longer: the two rates agree to well within a basis point.
    const diff =
      thirty.rate > BigInt(q.rateScaled)
        ? thirty.rate - BigInt(q.rateScaled)
        : BigInt(q.rateScaled) - thirty.rate;
    expect(diff * 10_000n).toBeLessThan(BigInt(q.rateScaled));
    expect(r.spot).toBeGreaterThan(0n);
    expect(r.asOf).toEqual(T0);
  });

  it("refuses a tenor outside the range in plain words", async () => {
    const d = deps();
    await expect(
      indicativeRates(d, {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: 1_000_000n,
        tenorsSeconds: [60],
      }),
    ).rejects.toMatchObject({ code: "TENOR_OUT_OF_RANGE" });
  });
});

describe("reading the market for a quote", () => {
  it("reads the feeds, the risk check and the venue together, refusing in a fixed order", async () => {
    // Each read takes 50 ms. Count how many are in flight at once rather than timing the
    // quote: a wall-clock bound failed on a loaded machine (CI, or turbo running every suite).
    // In sequence at most one read would be in flight; together, every feed and both risk reads.
    const d = deps();
    let inFlight = 0;
    let maxInFlight = 0;
    const slow =
      <A extends unknown[], R>(f: (...a: A) => Promise<R>) =>
      async (...a: A) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((r) => setTimeout(r, 50));
          return await f(...a);
        } finally {
          inFlight -= 1;
        }
      };
    const risk = d.risk as MemoryRiskReader;
    d.risk = { check: slow(risk.check.bind(risk)), netExposure: slow(risk.netExposure.bind(risk)) };
    d.priceFeeds = d.priceFeeds.map((f) => ({ ...f, getPrice: slow(f.getPrice.bind(f)) }));
    await createQuote(d, "k", body);
    expect(maxInFlight).toBe(d.priceFeeds.length + 2);

    // A stale price and a breached limit at once: the stale price is the answer, as before.
    const both = deps();
    (both.risk as MemoryRiskReader).paused = true;
    const stale = createAdapters(config, {
      clock: both.clock as SimClock,
      scenario: ["feed chainlink stale at minute 1"],
    });
    both.priceFeeds = stale.priceFeeds;
    (both.clock as SimClock).advance(3_600_000);
    await expect(createQuote(both, "k", body)).rejects.toMatchObject({ code: "STALE_PRICE" });

    // Only the limit breached: that is the answer.
    const limited = deps();
    (limited.risk as MemoryRiskReader).paused = true;
    await expect(createQuote(limited, "k", body)).rejects.toMatchObject({
      code: "LIMIT_EXCEEDED",
    });
  });
});
