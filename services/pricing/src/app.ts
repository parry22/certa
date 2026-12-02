import Fastify, { type FastifyInstance } from "fastify";
import type { CertaConfig } from "@certa/config";
import { systemClock, type Clock, type PriceFeed, type PriceQuote } from "@certa/adapters";
import { runHealthChecks, type HealthCheck } from "@certa/runtime";
import { PAIRS, type Pair } from "@certa/types";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { Refusal, createQuote, present, type EngineDeps } from "./engine.js";

export interface PricingDeps {
  config: CertaConfig;
  priceFeeds: PriceFeed[];
  /** Time source for staleness; tests pass the SimClock that drives the mocks. */
  clock?: Clock;
  logger?: boolean;
  /** Quote engine wiring; without it the service only answers /health. */
  engine?: Omit<EngineDeps, "config" | "clock" | "priceFeeds">;
  /** Bearer token for parameter changes (PRICING_ADMIN_TOKEN). */
  adminToken?: string;
}

const modelParams = z.object({
  model: z.object({
    rateBase: z.string().regex(/^\d+(\.\d{1,18})?$/),
    rateQuote: z.string().regex(/^\d+(\.\d{1,18})?$/),
    venueFeeBps: z.string().regex(/^\d+(\.\d{1,18})?$/),
    slippageAtDepthBps: z.string().regex(/^\d+(\.\d{1,18})?$/),
    fundingBpsPerYear: z.string().regex(/^\d+(\.\d{1,18})?$/),
    bufferK: z.string().regex(/^\d+(\.\d{1,18})?$/),
    volatility: z.string().regex(/^\d+(\.\d{1,18})?$/),
    depositBps: z.number().int().min(500).max(1000),
  }),
  feeTiers: z.record(z.string(), z.number().int().min(0).max(100)),
});

function sameToken(given: string | undefined, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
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
  engine,
  adminToken,
}: PricingDeps): FastifyInstance {
  const app = Fastify({ logger });

  if (engine) {
    const deps: EngineDeps = { ...engine, config, clock, priceFeeds };

    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof Refusal) {
        return reply
          .code(err.status)
          .send({ error: err.code, message: err.message, ...err.detail });
      }
      app.log.error(err);
      return reply
        .code(500)
        .send({ error: "INTERNAL", message: "Something went wrong; no quote was given." });
    });

    app.post("/quotes", async (req, reply) => {
      const key = req.headers["x-api-key"];
      if (typeof key !== "string" || key.length < 8) {
        return reply
          .code(401)
          .send({ error: "UNAUTHENTICATED", message: "Send an API key in the X-Api-Key header." });
      }
      return reply.code(201).send(await createQuote(deps, key, req.body));
    });

    app.get<{ Params: { id: string } }>("/quotes/:id", async (req, reply) => {
      const q = await engine.quotes.get(req.params.id);
      if (!q)
        return reply.code(404).send({ error: "NOT_FOUND", message: "No quote with that id." });
      return present(q, engine.signer.address);
    });

    app.get("/params", async () => engine.params.current());

    app.put<{ Body: { params: unknown; reason?: string; actor?: string } }>(
      "/params",
      async (req, reply) => {
        const auth = req.headers.authorization?.replace(/^Bearer /, "");
        if (!sameToken(auth, adminToken)) {
          return reply.code(403).send({
            error: "FORBIDDEN",
            message: "Changing pricing parameters needs the admin token.",
          });
        }
        const parsed = modelParams.safeParse(req.body?.params);
        if (!parsed.success || !req.body?.reason || !req.body?.actor) {
          return reply.code(400).send({
            error: "INVALID_REQUEST",
            message: "Send params, actor and a reason for the change.",
          });
        }
        const version = await engine.params.set(parsed.data, req.body.actor, req.body.reason);
        return { version };
      },
    );
  }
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
