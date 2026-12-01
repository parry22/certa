import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { SimClock, createAdapters } from "@certa/adapters";
import { buildPricing, pricesDisagree } from "./app.js";

const env = { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" };
const config = loadConfig(env, { localDeploymentsFile: null });

const health = async (scenario: string[], advanceMs = 0) => {
  const clock = new SimClock();
  const { priceFeeds } = createAdapters(config, { clock, scenario });
  clock.advance(advanceMs);
  const app = buildPricing({ config, priceFeeds, clock });
  return app.inject({ method: "GET", url: "/health" });
};

describe("pricing GET /health", () => {
  it("checks both mock price sources", async () => {
    const res = await health([]);
    expect(res.statusCode).toBe(200);
    expect(res.json().checks).toEqual({
      "feed:chainlink": "ok",
      "feed:stablefx": "ok",
      "feeds:agree": "ok",
    });
  });

  it("is degraded when real feeds are configured but not written yet", async () => {
    const real = loadConfig(
      { ...env, CERTA_ADAPTER_PRICE_FEED: "real" },
      { localDeploymentsFile: null },
    );
    const app = buildPricing({ config: real, priceFeeds: createAdapters(real).priceFeeds });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json().checks).toEqual({ "feed:priceFeed(not configured)": "fail" });
  });

  it("fails a feed older than pricing.maxFeedStalenessSeconds", async () => {
    expect(config.pricing.maxFeedStalenessSeconds).toBe(60);
    const fresh = await health(["feed chainlink stale at second 0"], 60_000);
    expect(fresh.statusCode).toBe(200);
    const stale = await health(["feed chainlink stale at second 0"], 61_000);
    expect(stale.statusCode).toBe(503);
    expect(stale.json().checks).toMatchObject({ "feed:chainlink": "fail", "feed:stablefx": "ok" });
  });

  it("fails when sources disagree by more than pricing.maxFeedDeviationBps", async () => {
    expect(config.pricing.maxFeedDeviationBps).toBe(15);
    const within = await health(["feed stablefx skew +0.15% at second 0"]);
    expect(within.statusCode).toBe(200);
    const apart = await health(["feed stablefx skew +0.16% at second 0"]);
    expect(apart.statusCode).toBe(503);
    expect(apart.json().checks).toEqual({
      "feed:chainlink": "ok",
      "feed:stablefx": "ok",
      "feeds:agree": "fail",
    });
  });
});

describe("pricesDisagree", () => {
  it("measures the gap against the lower price, in either order", () => {
    expect(pricesDisagree(10_000n, 10_015n, 15)).toBe(false);
    expect(pricesDisagree(10_016n, 10_000n, 15)).toBe(true);
    expect(pricesDisagree(10_000n, 10_000n, 1)).toBe(false);
  });
});
