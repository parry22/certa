import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { createAdapters } from "@certa/adapters";
import { buildPricing } from "./app.js";

const config = loadConfig({ DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" });

describe("pricing GET /health", () => {
  it("checks both mock price sources", async () => {
    const app = buildPricing({ config, priceFeeds: createAdapters(config).priceFeeds });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().checks).toEqual({ "feed:chainlink": "ok", "feed:stablefx": "ok" });
  });

  it("is degraded when real feeds are configured but not written yet", async () => {
    const real = loadConfig({
      DATABASE_URL: "postgresql://x",
      REDIS_URL: "redis://x",
      CERTA_ADAPTER_PRICE_FEED: "real",
    });
    const app = buildPricing({ config: real, priceFeeds: createAdapters(real).priceFeeds });
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(503);
  });
});
