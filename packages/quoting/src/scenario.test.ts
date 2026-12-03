import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { SimClock, createAdapters } from "@certa/adapters";
import { parseWad } from "@certa/pricing-model";
import { MemoryParamsStore, defaultParams, markToMarket, shiftedFeeds } from "./index.js";

const config = loadConfig(
  { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" },
  { localDeploymentsFile: null },
);
const T0 = new Date("2026-12-02T12:00:00Z");

describe("sandbox rate move (decision X8)", () => {
  const clock = new SimClock(T0);
  const { priceFeeds } = createAdapters(config, { clock, scenario: [] });

  it("moves every feed by the same basis points, keeping source and time", async () => {
    const up = shiftedFeeds(priceFeeds, 200);
    const down = shiftedFeeds(priceFeeds, -200);
    for (let i = 0; i < priceFeeds.length; i++) {
      const base = await priceFeeds[i]!.getPrice("USDC/EURC");
      const u = await up[i]!.getPrice("USDC/EURC");
      const d = await down[i]!.getPrice("USDC/EURC");
      expect(u.rate.scaled).toBe((base.rate.scaled * 10_200n) / 10_000n);
      expect(d.rate.scaled).toBe((base.rate.scaled * 9_800n) / 10_000n);
      expect(u.source).toBe(base.source);
      expect(u.updatedAt).toEqual(base.updatedAt);
    }
    expect(shiftedFeeds(priceFeeds, 0)).toBe(priceFeeds);
  });

  it("raises the mark-to-market loss of a sell_base lock when the market pays more EURC", async () => {
    const lock = {
      pair: "USDC/EURC" as const,
      side: "sell_base" as const,
      deliverAmount: 10_000_000_000n,
      receiveAmount: 9_180_000_000n,
      usdcNotional: 10_000_000_000n,
      maturity: new Date(T0.getTime() + 30 * 86_400_000),
    };
    const params = new MemoryParamsStore(defaultParams(config));
    const flat = await markToMarket({ config, clock, priceFeeds, params }, lock);
    const moved = await markToMarket(
      { config, clock, priceFeeds: shiftedFeeds(priceFeeds, 300), params },
      lock,
    );
    expect(moved.customerLoss).toBeGreaterThan(flat.customerLoss);
    expect(moved.forward).toBeGreaterThan(parseWad("0.94"));
  });
});
