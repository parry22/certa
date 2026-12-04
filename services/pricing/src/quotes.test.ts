import { describe, expect, it } from "vitest";
import { recoverTypedDataAddress, type Address } from "viem";
import { loadConfig } from "@certa/config";
import { MockVenue, SimClock, createAdapters } from "@certa/adapters";
import { parseMoney } from "@certa/money";
import { buildPricing } from "./app.js";
import {
  hashKey,
  MemoryRateLimiter,
  MemoryRiskReader,
  createSigner,
  MemoryParamsStore,
  MemoryQuoteStore,
  defaultParams,
  QUOTE_TYPES,
  quoteDomain,
  pairIdOf,
} from "@certa/quoting";

const env = { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" };
const config = loadConfig(env, { localDeploymentsFile: null });
const LOCK_MANAGER = "0xC02E072328C2469Dee00E07AF5585E76322bd2b4" as Address;
// Anvil's public test key 0; never holds value.
const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const CUSTOMER = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";

function setup(
  opts: {
    scenario?: string[];
    depth?: string;
    perMinute?: number;
    keys?: ReadonlySet<string> | "any";
  } = {},
) {
  const clock = new SimClock(new Date("2026-12-02T12:00:00Z"));
  const { priceFeeds, scenario } = createAdapters(config, { clock, scenario: opts.scenario ?? [] });
  const venue = new MockVenue(scenario, priceFeeds[0]!, {
    depth: parseMoney(opts.depth ?? "2000000", "USDC"),
  });
  const risk = new MemoryRiskReader(config);
  const params = new MemoryParamsStore(defaultParams(config));
  const quotes = new MemoryQuoteStore();
  const signer = createSigner(KEY, config.chain.id, LOCK_MANAGER);
  const app = buildPricing({
    config,
    priceFeeds,
    clock,
    adminToken: "admin-token-123",
    apiKeyHashes: opts.keys ?? "any",
    engine: {
      venue,
      risk,
      signer,
      limiter: new MemoryRateLimiter(opts.perMinute ?? 1000),
      params,
      quotes,
    },
  });
  const post = (body: object, key = "test-key-0001") =>
    app.inject({ method: "POST", url: "/quotes", headers: { "x-api-key": key }, payload: body });
  const get = (id: string, key = "test-key-0001") =>
    app.inject({ method: "GET", url: `/quotes/${id}`, headers: { "x-api-key": key } });
  return { app, clock, risk, params, quotes, signer, post, get, priceFeeds, scenario };
}

const body = {
  pair: "USDC/EURC",
  side: "sell_base",
  usdcNotional: "10000000000",
  tenorSeconds: 30 * 86400,
  customer: CUSTOMER,
};

describe("POST /quotes", () => {
  it("returns a 30-second quote signed by the PRICER key, every component stored", async () => {
    const { post, get, signer, quotes } = setup();
    const res = await post(body);
    expect(res.statusCode).toBe(201);
    const q = res.json();
    expect(q.expiry - Math.floor(new Date("2026-12-02T12:00:00Z").getTime() / 1000)).toBe(30);
    // The tenor counts from the quote's expiry, the latest moment the lock can be created.
    expect(q.maturity - q.expiry).toBe(30 * 86400);
    expect(BigInt(q.receiveAmount)).toBeLessThan(10_000_000_000n);
    expect(q.fee).toEqual({ amount: "30000000", bps: 30 });
    expect(q.deposit).toBe("500000000");
    expect(q.components).toMatchObject({
      rateBase: "0.0403",
      rateQuote: "0.02445",
      tier: "standard",
    });
    const recovered = await recoverTypedDataAddress({
      domain: quoteDomain(config.chain.id, LOCK_MANAGER),
      types: QUOTE_TYPES,
      primaryType: "Quote",
      message: {
        customer: q.customer,
        receiver: q.receiver,
        pairId: pairIdOf("USDC/EURC"),
        side: 0,
        deliverAmount: BigInt(q.deliverAmount),
        receiveAmount: BigInt(q.receiveAmount),
        rate: BigInt(q.rateScaled),
        fee: BigInt(q.fee.amount),
        partnerMarkup: 0n,
        deposit: BigInt(q.deposit),
        maturity: BigInt(q.maturity),
        expiry: BigInt(q.expiry),
        nonce: BigInt(q.nonce),
        partnerId: q.partnerId,
      },
      signature: q.eip712.signature,
    });
    expect(recovered).toBe(signer.address);
    expect(quotes.quotes.size).toBe(1);
    const again = await get(q.quoteId);
    expect(again.json().eip712.signature).toBe(q.eip712.signature);
    expect((await get("nope")).statusCode).toBe(404);
    // Only the key that asked for a quote can read it back.
    expect((await get(q.quoteId, "another-key-02")).statusCode).toBe(404);
  });

  it("charges the venue's funding net of the forward points, either way (decision 2026-12-04)", async () => {
    // The mock venue's funding is -1.5%/year: shorts pay longs. A sell_base lock is hedged
    // short USDC, so it pays 150 bps a year; a buy_base hedge is long and earns it. The forward
    // points are worth about 158.5 bps a year (SOFR 4.03% − €STR 2.445%), so over 30 days each
    // side is left with the difference, about 0.7 bps: a credit to sell_base, a cost to buy_base.
    const { post } = setup();
    const sell = (await post(body)).json();
    const buy = (await post({ ...body, side: "buy_base" })).json();
    for (const q of [sell, buy]) expect(q.components.venueFundingBpsPerYear).toBe("-150");
    expect(Number(sell.components.fundingBps)).toBeCloseTo(-0.67, 1);
    expect(Number(buy.components.fundingBps)).toBeCloseTo(0.7, 1);
    // Both price off what the hedge locks: spot / (1 ± funding × t), less the two fills.
    for (const [q, sign] of [
      [sell, -1],
      [buy, 1],
    ] as const) {
      const c = q.components;
      const keep = (2 * Number(c.venueFeeBps) + Number(c.slippageBps) + Number(c.bufferBps)) / 1e4;
      expect(Number(q.rate)).toBeCloseTo(Number(c.hedgeForward) * (1 + sign * keep), 9);
    }
  });

  it("prices weekend and intraday locks and an exact maturity date", async () => {
    const { post } = setup();
    expect((await post({ ...body, tenorSeconds: 3600 })).statusCode).toBe(201);
    expect((await post({ ...body, tenorSeconds: 72 * 3600 })).statusCode).toBe(201);
    const at = Math.floor(new Date("2027-01-15T00:00:00Z").getTime() / 1000);
    const res = await post({ ...body, tenorSeconds: undefined, maturity: at });
    expect(res.json().maturity).toBe(at);
  });

  it("never signs a tenor LockManager would reject when the lock is created at expiry", async () => {
    const { post } = setup();
    const now = Math.floor(new Date("2026-12-02T12:00:00Z").getTime() / 1000);
    // One hour after the quote's expiry is the shortest lock.
    const hour = (await post({ ...body, tenorSeconds: 3600 })).json();
    expect(hour.maturity - hour.expiry).toBe(3600);
    // An exact maturity one hour from now would be under an hour at expiry.
    const short = await post({ ...body, tenorSeconds: undefined, maturity: now + 3600 });
    expect(short.json().error).toBe("TENOR_OUT_OF_RANGE");
    // 365 days is capped so the tenor is never above the maximum, even if created at once.
    const year = (await post({ ...body, tenorSeconds: 365 * 86400 })).json();
    expect(year.maturity - now).toBe(365 * 86400);
  });

  it("refuses an amount too small for the pool to reserve", async () => {
    const { post } = setup();
    const res = await post({ ...body, usdcNotional: "9" });
    expect(res.json()).toMatchObject({ error: "INVALID_REQUEST" });
    expect((await post({ ...body, usdcNotional: "10" })).statusCode).toBe(201);
  });

  it("keeps a 5% markup within LockManager's floor cap", async () => {
    const { post } = setup();
    const partnerId = `0x${"ab".repeat(32)}`;
    const q = (
      await post({ ...body, usdcNotional: "1234567891", partnerId, spreadPercent: "5" })
    ).json();
    expect(BigInt(q.partnerMarkup)).toBe((1_234_567_891n * 500n) / 10_000n);
  });

  it("adds a partner markup to the upfront amount without touching the rate", async () => {
    const { post } = setup();
    const partnerId = `0x${"ab".repeat(32)}`;
    const plain = (await post(body)).json();
    const marked = (await post({ ...body, partnerId, spreadPercent: "0.5" })).json();
    expect(marked.partnerMarkup).toBe("50000000"); // 0.5% of 10,000 USDC
    expect(marked.rate).toBe(plain.rate);
    expect(marked.receiveAmount).toBe(plain.receiveAmount);
    const res = await post({ ...body, spreadPercent: "0.5" });
    expect(res.json().message).toMatch(/partnerId/);
    expect((await post({ ...body, partnerId, spreadPercent: "5.5" })).statusCode).toBe(400);
  });

  it("refuses a stale price source, in plain words", async () => {
    const { post, clock } = setup({ scenario: ["feed chainlink stale at second 0"] });
    clock.advance(61_000);
    const res = await post(body);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: "STALE_PRICE", source: "chainlink" });
    expect(res.json().message).toMatch(/60-second limit/);
  });

  it("refuses when the sources disagree by more than 0.15%", async () => {
    const { post } = setup({ scenario: ["feed stablefx skew +0.2% at second 0"] });
    const res = await post(body);
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("FEEDS_DISAGREE");
  });

  it("names the risk limit a lock would break", async () => {
    const { post, risk } = setup();
    const over = await post({ ...body, usdcNotional: "100000000001" });
    expect(over.statusCode).toBe(422);
    expect(over.json()).toMatchObject({ error: "LIMIT_EXCEEDED", limit: "PER_LOCK" });
    expect(over.json().message).toBe("This lock is above the $100,000 per-lock limit.");
    risk.net = 990_000_000_000n;
    const net = await post({ ...body, usdcNotional: "20000000000" });
    expect(net.json()).toMatchObject({ limit: "NET_PER_PAIR" });
    expect((await post({ ...body, side: "buy_base" })).statusCode).toBe(201);
    risk.paused = true;
    expect((await post(body)).json().limit).toBe("PAUSED");
  });

  it("refuses amounts the venue cannot absorb", async () => {
    const { post } = setup({ depth: "5000" });
    const res = await post(body);
    expect(res.json().error).toBe("INSUFFICIENT_LIQUIDITY");
  });

  it("rate-limits per API key", async () => {
    const { post } = setup({ perMinute: 3 });
    for (let i = 0; i < 3; i++) expect((await post(body)).statusCode).toBe(201);
    const limited = await post(body);
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe("RATE_LIMITED");
    expect((await post(body, "another-key-02")).statusCode).toBe(201);
  });

  it("rejects bad requests and missing keys", async () => {
    const { post, app } = setup();
    expect((await post({ ...body, usdcNotional: "-1" })).json().error).toBe("INVALID_REQUEST");
    expect((await post({ ...body, tenorSeconds: 600 })).json().error).toBe("TENOR_OUT_OF_RANGE");
    expect((await post({ ...body, tenorSeconds: 800 * 86400 })).json().error).toBe(
      "TENOR_OUT_OF_RANGE",
    );
    expect((await post({ ...body, maturity: 2_000_000_000 })).json().error).toBe("INVALID_REQUEST");
    expect((await post({ ...body, tier: "gold" })).json().message).toMatch(/Unknown pricing tier/);
    const res = await app.inject({ method: "POST", url: "/quotes", payload: body });
    expect(res.statusCode).toBe(401);
  });

  it("accepts only listed API keys outside local runs", async () => {
    const { post } = setup({ keys: new Set([hashKey("listed-key-0001")]) });
    expect((await post(body, "listed-key-0001")).statusCode).toBe(201);
    const unknown = await post(body, "random-key-9999");
    expect(unknown.statusCode).toBe(401);
    // No keys configured: closed, not open.
    const closed = setup({ keys: new Set() });
    expect((await closed.post(body, "listed-key-0001")).statusCode).toBe(401);
  });

  it("needs two price sources", async () => {
    const one = setup();
    one.priceFeeds.splice(1);
    const res = await one.post(body);
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("STALE_PRICE");
  });
});

describe("pricing parameters", () => {
  it("are versioned, audited and only changed with the admin token", async () => {
    const { app, params, post } = setup();
    const current = (await app.inject({ method: "GET", url: "/params" })).json();
    expect(current.version).toBe(0);
    const next = { ...current.params, feeTiers: { standard: 30, partner: 20 } };
    const denied = await app.inject({
      method: "PUT",
      url: "/params",
      payload: { params: next, actor: "x", reason: "y" },
    });
    expect(denied.statusCode).toBe(403);
    const ok = await app.inject({
      method: "PUT",
      url: "/params",
      headers: { authorization: "Bearer admin-token-123" },
      payload: { params: next, actor: "ops@certa", reason: "partner tier" },
    });
    expect(ok.json().version).toBe(1);
    expect(params.history[0]).toMatchObject({ actor: "ops@certa", reason: "partner tier" });
    const q = (await post({ ...body, tier: "partner" })).json();
    expect(q.fee.bps).toBe(20);
    expect(q.paramsVersion).toBe(1);
    const bad = await app.inject({
      method: "PUT",
      url: "/params",
      headers: { authorization: "Bearer admin-token-123" },
      payload: { params: { ...next, feeTiers: { standard: 500 } }, actor: "a", reason: "b" },
    });
    expect(bad.statusCode).toBe(400);
    const put = (p: object) =>
      app.inject({
        method: "PUT",
        url: "/params",
        headers: { authorization: "Bearer admin-token-123" },
        payload: { params: p, actor: "a", reason: "b" },
      });
    // Typos that would break every quote are refused.
    expect((await put({ ...next, model: { ...next.model, rateBase: "4.03" } })).statusCode).toBe(
      400,
    );
    expect((await put({ ...next, feeTiers: { partner: 20 } })).statusCode).toBe(400);
  });
});

describe("latency", () => {
  it("answers in under 300 ms at p95 locally", async () => {
    const { post } = setup();
    await post(body); // warm up
    const times: number[] = [];
    for (let i = 0; i < 200; i++) {
      const t0 = performance.now();
      const res = await post({ ...body, usdcNotional: String(1_000_000_000 + i) });
      times.push(performance.now() - t0);
      expect(res.statusCode).toBe(201);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)]!;
    console.log(`quote latency p50 ${times[100]!.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`);
    expect(p95).toBeLessThan(300);
  }, 60_000);
});
