import { describe, expect, it } from "vitest";
import { verifyTypedData, type Address } from "viem";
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
  WINDOW_QUOTE_TYPES,
  pairIdOf,
  windowQuoteDomain,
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

describe("funding net of the forward points (decision 2026-12-04)", () => {
  async function quoteWith(fundingBps: number, side: "sell_base" | "buy_base") {
    const d = deps();
    const { priceFeeds, scenario } = createAdapters(config, { clock: d.clock, scenario: [] });
    d.priceFeeds = priceFeeds;
    d.venue = new MockVenue(scenario, priceFeeds[0]!, {
      depth: parseMoney("2000000", "USDC"),
      fundingBps,
    });
    const q = await createQuote(d, "k", { ...body, side, tenorSeconds: 180 * 86400 });
    const c = q.components as Record<string, string>;
    return { q, c, num: (k: string) => Number(c[k]) };
  }

  it("prices off what the perp hedge locks: spot carried at the venue's funding", async () => {
    for (const side of ["sell_base", "buy_base"] as const) {
      for (const fundingBps of [0, -150, 150]) {
        const { q, num } = await quoteWith(fundingBps, side);
        // A sell_base hedge is short USDC: it pays funding when shorts pay (rate < 0).
        const pays = (side === "sell_base" ? -fundingBps : fundingBps) / 10_000;
        const t = num("tYears");
        // Funding accrues on the hedge's USDC size, E / spot: H = spot / (1 ± funding × t).
        const h = num("spot") / (side === "sell_base" ? 1 + pays * t : 1 - pays * t);
        expect(num("hedgeForward")).toBeCloseTo(h, 9);
        const keep = (num("venueFeeBps") * 2 + num("slippageBps") + num("bufferBps")) / 10_000;
        const rate = Number(q.rate);
        expect(rate).toBeCloseTo(h * (side === "sell_base" ? 1 - keep : 1 + keep), 9);
        // The old decomposition still holds: rate = F × (1 ∓ (hedge cost + buffer)).
        const adj = (num("hedgeCostBps") + num("bufferBps")) / 10_000;
        expect(rate).toBeCloseTo(num("forward") * (side === "sell_base" ? 1 - adj : 1 + adj), 9);
      }
    }
  });

  it("counts the carry once: funding equal to the forward points prices near the forward", async () => {
    // EUR rates 2.445%, USD 4.03%: the carry is about 158.5 bps a year. A venue charging the
    // sell_base hedge 150 bps a year leaves only the difference, about 4 bps over 180 days (it
    // was 74 bps when funding was charged on top of the forward points).
    const { num } = await quoteWith(-150, "sell_base");
    expect(Math.abs(num("fundingBps"))).toBeLessThan(5);
    // With no funding at the venue the hedge keeps the carry, and the quote passes it on.
    const free = await quoteWith(0, "sell_base");
    expect(free.num("fundingBps")).toBeLessThan(-70);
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

describe("window quotes (2026-12-04)", () => {
  const WLM = "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address;
  const windowDeps = () => {
    const d = deps();
    d.signer = createSigner(KEY, config.chain.id, LOCK_MANAGER, WLM);
    return d;
  };
  const t0 = Math.floor(T0.getTime() / 1000);

  it("signs a WindowQuote under WindowLockManager's domain and stores the window", async () => {
    const d = windowDeps();
    const windowStart = t0 + 10 * 86400;
    const q = await createQuote(d, "k", { ...body, windowStart });
    expect(q.windowStart).toBe(windowStart);
    expect(d.quotes.quotes.get(q.quoteId)!.windowStart).toEqual(new Date(windowStart * 1000));
    const message = {
      customer: q.customer as Address,
      receiver: q.receiver as Address,
      pairId: pairIdOf("USDC/EURC"),
      side: 0,
      deliverAmount: BigInt(q.deliverAmount),
      receiveAmount: BigInt(q.receiveAmount),
      rate: BigInt(q.rateScaled),
      fee: BigInt(q.fee.amount),
      partnerMarkup: BigInt(q.partnerMarkup),
      deposit: BigInt(q.deposit),
      windowStart: BigInt(windowStart),
      maturity: BigInt(q.maturity),
      expiry: BigInt(q.expiry),
      nonce: BigInt(q.nonce),
      partnerId: q.partnerId as `0x${string}`,
    };
    const ok = await verifyTypedData({
      address: d.signer.address,
      domain: windowQuoteDomain(config.chain.id, WLM),
      types: WINDOW_QUOTE_TYPES,
      primaryType: "WindowQuote",
      message,
      signature: q.eip712.signature as `0x${string}`,
    });
    expect(ok).toBe(true);
    expect(q.components).toMatchObject({ windowStart: String(windowStart) });
    expect(["window_start", "maturity"]).toContain(q.components.windowWorstEnd);
  });

  it("prices a buyer of USDC at the worse end: never below the plain lock", async () => {
    const plain = await createQuote(windowDeps(), "k", { ...body, side: "buy_base" });
    const window = await createQuote(windowDeps(), "k", {
      ...body,
      side: "buy_base",
      windowStart: t0,
    });
    expect(BigInt(window.rateScaled) >= BigInt(plain.rateScaled)).toBe(true);
    expect(window.fee).toEqual(plain.fee);
    expect(window.deposit).toBe(plain.deposit);
  });

  it("refuses a window after maturity, and window quotes where no WindowLockManager is", async () => {
    await expect(
      createQuote(windowDeps(), "k", { ...body, windowStart: t0 + 31 * 86400 }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST", status: 400 });
    await expect(createQuote(deps(), "k", { ...body, windowStart: t0 })).rejects.toMatchObject({
      code: "UNAVAILABLE",
      status: 503,
    });
    // A regular quote has no window.
    expect((await createQuote(windowDeps(), "k", body)).windowStart).toBeNull();
  });
});
