import Fastify, { type FastifyInstance } from "fastify";
import type { CertaConfig } from "@certa/config";
import { systemClock, type Clock, type PriceFeed, type PriceQuote } from "@certa/adapters";
import { runHealthChecks, type HealthCheck } from "@certa/runtime";
import { PAIRS, type Pair } from "@certa/types";

export interface PricingDeps {
  config: CertaConfig;
  priceFeeds: PriceFeed[];
  /** Time source for staleness; tests pass the SimClock that drives the mocks. */
  clock?: Clock;
  logger?: boolean;
}

/** True when `a` and `b` differ by more than `maxBps` of the lower one (as OracleAdapter.sol). */
export function pricesDisagree(a: bigint, b: bigint, maxBps: number): boolean {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return (hi - lo) * 10_000n > lo * BigInt(maxBps);
}

/**
 * Pricing engine (Phase 2 adds signed quotes). Phase 0: health only. Every configured
 * price source must answer for every pair with a price no older than
 * pricing.maxFeedStalenessSeconds, and the sources must agree within
 * pricing.maxFeedDeviationBps; otherwise /health is 503.
 */
export function buildPricing({
  config,
  priceFeeds,
  clock = systemClock,
  logger = false,
}: PricingDeps): FastifyInstance {
  const app = Fastify({ logger });
  const { maxFeedStalenessSeconds, maxFeedDeviationBps } = config.pricing;
  const maxAgeMs = maxFeedStalenessSeconds * 1_000;

  app.get("/health", async (_req, reply) => {
    // One fetch per feed and pair, shared by the freshness and agreement checks.
    const fetched = new Map<PriceFeed, Map<Pair, Promise<PriceQuote>>>();
    const quote = (feed: PriceFeed, pair: Pair) => {
      let byPair = fetched.get(feed);
      if (!byPair) fetched.set(feed, (byPair = new Map()));
      let q = byPair.get(pair);
      if (!q) {
        q = Promise.resolve().then(() => feed.getPrice(pair));
        q.catch(() => {}); // failures are reported by the checks below
        byPair.set(pair, q);
      }
      return q;
    };

    const checks: Record<string, HealthCheck> = {};
    for (const feed of priceFeeds) {
      checks[`feed:${feed.source}`] = async () => {
        for (const pair of PAIRS) {
          const q = await quote(feed, pair);
          const ageMs = clock.now().getTime() - q.updatedAt.getTime();
          if (q.rate.scaled <= 0n || ageMs > maxAgeMs) return false;
        }
        return true;
      };
    }
    if (priceFeeds.length > 1) {
      checks["feeds:agree"] = async () => {
        for (const pair of PAIRS) {
          const rates = await Promise.all(priceFeeds.map((f) => quote(f, pair)));
          const scaled = rates.map((r) => r.rate.scaled);
          const lo = scaled.reduce((a, b) => (b < a ? b : a));
          const hi = scaled.reduce((a, b) => (b > a ? b : a));
          if (pricesDisagree(lo, hi, maxFeedDeviationBps)) return false;
        }
        return true;
      };
    }
    const report = await runHealthChecks("pricing", config, checks);
    return reply.code(report.status === "ok" ? 200 : 503).send(report);
  });

  return app;
}
