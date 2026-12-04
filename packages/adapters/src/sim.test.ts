import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { parseMoney } from "@certa/money";
import { SimClock } from "./clock.js";
import { adapterKind, adapterKinds, createAdapters } from "./registry.js";
import {
  FALLBACK_EUR_USD,
  MemoryMarketState,
  RedisMarketState,
  STALE_BACKDATE_MS,
  SimMarket,
  decimalToWad,
  fetchEurUsd,
  rateFrom,
  simOptionsFromEnv,
  simVenueFundingBps,
  type Fetcher,
  type MarketRedis,
} from "./sim.js";

const WAD = 10n ** 18n;
const EURUSD = decimalToWad("1.08");
const env = {
  DATABASE_URL: "postgresql://x",
  REDIS_URL: "redis://x",
  CERTA_ADAPTER_PRICE_FEED: "sim",
  CERTA_ADAPTER_FX_VENUE: "sim",
};

/** A fetch that answers from a script and counts calls per host. */
function fakeFetch(answers: Record<string, () => unknown>) {
  const calls: string[] = [];
  const fetcher: Fetcher = async (url) => {
    const host = new URL(url).host;
    calls.push(host);
    const make = answers[host];
    if (!make) throw new Error("network down");
    const body = make();
    if (body instanceof Error) throw body;
    return { ok: true, status: 200, json: async () => body };
  };
  return { fetcher, calls };
}

const coinbase = (amount: string) => () => ({ data: { amount, base: "EUR", currency: "USD" } });

function liveMarket(answers: Record<string, () => unknown>, clock = new SimClock()) {
  const f = fakeFetch(answers);
  const market = new SimMarket({
    state: new MemoryMarketState(clock),
    clock,
    reference: { kind: "live", fetch: f.fetcher, pollMs: 60_000 },
    cacheMs: 0,
  });
  return { market, clock, ...f };
}

describe("the live EUR/USD source", () => {
  it("reads Coinbase's spot price", async () => {
    const { fetcher } = fakeFetch({ "api.coinbase.com": coinbase("1.0845") });
    expect(await fetchEurUsd(fetcher)).toEqual({
      eurUsd: decimalToWad("1.0845"),
      source: "coinbase",
    });
  });

  it("falls back to the ECB rate (Frankfurter) when Coinbase is down", async () => {
    const { fetcher, calls } = fakeFetch({
      "api.frankfurter.dev": () => ({ base: "EUR", rates: { USD: 1.0832 } }),
    });
    expect(await fetchEurUsd(fetcher)).toEqual({
      eurUsd: decimalToWad("1.0832"),
      source: "ecb-frankfurter",
    });
    expect(calls).toEqual(["api.coinbase.com", "api.frankfurter.dev"]);
  });

  it("refuses an answer that is not a sane EUR/USD price", async () => {
    const { fetcher } = fakeFetch({ "api.coinbase.com": coinbase("108.4") });
    await expect(fetchEurUsd(fetcher)).rejects.toThrow(/out of range/);
    await expect(
      fetchEurUsd(fakeFetch({ "api.coinbase.com": () => ({ data: {} }) }).fetcher),
    ).rejects.toThrow(/No EUR\/USD source/);
  });
});

describe("the simulated market", () => {
  it("quotes EURC per USDC as 1 / EURUSD, polling at most once a minute", async () => {
    const { market, clock, calls } = liveMarket({ "api.coinbase.com": coinbase("1.08") });
    const s = await market.snapshot();
    expect(s.rate).toBe(rateFrom(EURUSD, 0));
    expect((s.rate * EURUSD) / WAD).toBeGreaterThan(WAD - 2n);
    expect(s.health.status).toBe("live");
    clock.advance(30_000);
    await market.snapshot();
    clock.advance(29_000);
    await market.snapshot();
    expect(calls).toHaveLength(1);
    clock.advance(1_000);
    await market.snapshot(); // starts a background refresh
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(2);
  });

  it("keeps the last price and reports degraded when the source goes down", async () => {
    let up = true;
    const { market, clock } = liveMarket({
      "api.coinbase.com": () => (up ? coinbase("1.10")() : new Error("503")),
    });
    const first = await market.snapshot();
    up = false;
    clock.advance(61_000);
    await market.snapshot();
    await new Promise((r) => setTimeout(r, 0));
    const after = await market.snapshot();
    expect(after.rate).toBe(first.rate);
    expect(after.health.status).toBe("degraded");
    expect(after.health.lastError).toMatch(/No EUR\/USD source/);
    // Still quoting: the feeds stay fresh, only health says the outside source is down.
    expect(after.updatedAt).toBe(clock.now().getTime());
  });

  it("starts from the mock rate, degraded, when no source has ever answered", async () => {
    const { market } = liveMarket({});
    const s = await market.snapshot();
    expect(s.health.status).toBe("degraded");
    expect(s.health.eurUsd).toBe(FALLBACK_EUR_USD);
  });

  it("moves EUR by the overlay: ramped for a move, at once for a shock", async () => {
    const clock = new SimClock();
    const market = new SimMarket({
      state: new MemoryMarketState(clock),
      clock,
      reference: { kind: "fixed", eurUsd: EURUSD },
      cacheMs: 0,
    });
    const flat = (await market.snapshot()).rate;
    await market.setOverlay({ kind: "move", eurMoveBps: 1000, rampSeconds: 60, setBy: "t" });
    clock.advance(30_000);
    expect((await market.snapshot()).shiftBps).toBe(500);
    clock.advance(30_000);
    const up = await market.snapshot();
    expect(up.shiftBps).toBe(1000);
    // EUR 10% dearer: a USDC buys 1/1.1 as many EURC.
    expect(up.rate).toBe((flat * 10n) / 11n + (((flat * 10n) % 11n) * 2n >= 11n ? 1n : 0n));
    await market.setOverlay({ kind: "shock", eurMoveBps: -2000, setBy: "t" });
    expect((await market.snapshot()).shiftBps).toBe(-2000);
    await market.clearOverlay("t");
    expect((await market.snapshot()).rate).toBe(flat);
    const history = await market.state.history(10);
    expect(history.map((h) => h.action)).toEqual(["clear", "set", "set"]);
  });

  it("freezes the price as stale, dated past the quoting limit, until it expires", async () => {
    const clock = new SimClock();
    const market = new SimMarket({
      state: new MemoryMarketState(clock),
      clock,
      reference: { kind: "fixed", eurUsd: EURUSD },
      cacheMs: 0,
    });
    await market.setOverlay({ kind: "shock", eurMoveBps: 500, setBy: "ops" });
    const shifted = (await market.snapshot()).rate;
    await market.setOverlay({ kind: "stale", ttlSeconds: 60, setBy: "ops" });
    const s = await market.snapshot();
    expect(s.stale).toBe(true);
    expect(s.rate).toBe(shifted);
    expect(clock.now().getTime() - s.updatedAt).toBe(STALE_BACKDATE_MS);
    // The risk monitor's view ignores the drill.
    expect((await market.snapshot({ ignoreStale: true })).updatedAt).toBe(clock.now().getTime());
    clock.advance(60_000);
    const after = await market.snapshot();
    expect(after.stale).toBe(false);
    expect(after.overlay).toBeNull();
  });

  it("refuses overlays out of bounds", async () => {
    const clock = new SimClock();
    const market = new SimMarket({
      state: new MemoryMarketState(clock),
      clock,
      reference: { kind: "fixed", eurUsd: EURUSD },
    });
    const bad = [
      { kind: "move" as const, eurMoveBps: 3001, setBy: "t" },
      { kind: "move" as const, setBy: "t" },
      { kind: "shock" as const, eurMoveBps: 100, ttlSeconds: 3601, setBy: "t" },
      { kind: "move" as const, eurMoveBps: 100, rampSeconds: 120, ttlSeconds: 60, setBy: "t" },
    ];
    for (const b of bad) await expect(market.setOverlay(b)).rejects.toThrow();
  });
});

/** A Redis stand-in with the commands the shared state uses. */
function fakeRedis(clock: SimClock): MarketRedis {
  const kv = new Map<string, { v: string; until: number }>();
  const lists = new Map<string, string[]>();
  const live = (k: string) => {
    const e = kv.get(k);
    if (e && e.until <= clock.now().getTime()) kv.delete(k);
    return kv.get(k);
  };
  return {
    async get(k: string) {
      return live(k)?.v ?? null;
    },
    async set(k: string, v: string, px?: "PX", ms?: number, nx?: "NX") {
      if (nx && live(k)) return null;
      kv.set(k, { v, until: px ? clock.now().getTime() + ms! : Infinity });
      return "OK";
    },
    async del(k: string) {
      return kv.delete(k) ? 1 : 0;
    },
    async lpush(k: string, v: string) {
      const l = lists.get(k) ?? [];
      l.unshift(v);
      lists.set(k, l);
      return l.length;
    },
    async ltrim(k: string, a: number, b: number) {
      lists.set(k, (lists.get(k) ?? []).slice(a, b + 1));
      return "OK";
    },
    async lrange(k: string, a: number, b: number) {
      return (lists.get(k) ?? []).slice(a, b + 1);
    },
  } as MarketRedis;
}

describe("shared market state in Redis", () => {
  it("lets every process see one overlay and fetches the live price once", async () => {
    const clock = new SimClock();
    const redis = fakeRedis(clock);
    const f = fakeFetch({ "api.coinbase.com": coinbase("1.08") });
    const make = () =>
      new SimMarket({
        state: new RedisMarketState(redis, clock),
        clock,
        reference: { kind: "live", fetch: f.fetcher },
        cacheMs: 0,
      });
    const api = make();
    const hedger = make();
    await api.setOverlay({ kind: "shock", eurMoveBps: 2000, setBy: "ops" });
    const [a, h] = [await api.snapshot(), await hedger.snapshot()];
    expect(h.rate).toBe(a.rate);
    expect(h.overlay?.setBy).toBe("ops");
    expect(f.calls).toHaveLength(1);
    clock.advance(901_000); // the default 15-minute TTL
    expect((await hedger.snapshot()).overlay).toBeNull();
  });
});

describe("sim adapters from config", () => {
  it("wires two sim feeds and a sim venue that fills at the simulated price", async () => {
    const clock = new SimClock();
    const a = createAdapters(loadConfig(env), {
      clock,
      sim: { reference: { kind: "fixed", eurUsd: EURUSD }, cacheMs: 0 },
    });
    expect(adapterKinds(a)).toMatchObject({ priceFeed: "sim", fxVenue: "sim", kyb: "mock" });
    expect(adapterKind(a.fxVenue)).toBe("sim");
    expect(a.priceFeeds.map((f) => f.source)).toEqual(["sim-primary", "sim-secondary"]);
    await a.fxVenue.addMargin(parseMoney("1000", "USDC"));
    await a.market!.setOverlay({ kind: "shock", eurMoveBps: -1000, setBy: "t" });
    const mid = (await a.fxVenue.getMid("USDC/EURC")).scaled;
    expect(mid).toBe(rateFrom(EURUSD, -1000));
    const o = await a.fxVenue.placeOrder({
      pair: "USDC/EURC",
      side: "sell",
      size: parseMoney("3", "USDC"),
    });
    expect(o.status).toBe("filled");
    expect(o.fee.minor).toBe(600n); // 2 bps of 3 USDC
    expect(a.fxVenue.name).toBe("sim-venue");
  });

  it("reads its settings from the environment", () => {
    const rates = { rateBase: "0.0403", rateQuote: "0.02445" };
    // Funding defaults to the rate gap: shorts pay longs SOFR − €STR, 158.5 bps a year.
    expect(simOptionsFromEnv({}, rates)).toEqual({
      reference: { kind: "live", pollMs: 60_000 },
      venue: { feeBps: 2n, fundingBps: -158.5 },
    });
    expect(simVenueFundingBps({ rateBase: "0.05", rateQuote: "0.05" })).toBe(0);
    expect(
      simOptionsFromEnv(
        {
          CERTA_SIM_FIXED_EURUSD: "1.1",
          CERTA_SIM_VENUE_FEE_BPS: "1",
          CERTA_SIM_VENUE_FUNDING_BPS: "-150",
        },
        rates,
      ),
    ).toEqual({
      reference: { kind: "fixed", eurUsd: decimalToWad("1.1") },
      venue: { feeBps: 1n, fundingBps: -150 },
    });
    expect(() => simOptionsFromEnv({ CERTA_SIM_POLL_SECONDS: "5" }, rates)).toThrow(/30/);
  });
});
