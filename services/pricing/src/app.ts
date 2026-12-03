import Fastify, { type FastifyInstance } from "fastify";
import type { CertaConfig } from "@certa/config";
import { systemClock, type Clock, type PriceFeed, type PriceQuote } from "@certa/adapters";
import { runHealthChecks, type HealthCheck } from "@certa/runtime";
import { PAIRS, type Pair } from "@certa/types";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { Refusal, createQuote, hashKey, present, type EngineDeps } from "@certa/quoting";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function shortMessage(err: unknown): string {
  if (err && typeof err === "object" && "shortMessage" in err) return String(err.shortMessage);
  return err instanceof Error ? err.message.replace(/https?:\/\/\S+/g, "<url>") : String(err);
}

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
  /**
   * SHA-256 hashes (hex) of the API keys allowed to request quotes (PRICING_API_KEY_HASHES).
   * `"any"` accepts every key and is only for the local environment; without either, no
   * key is accepted. Phase 4 replaces this with partner keys in the database.
   */
  apiKeyHashes?: ReadonlySet<string> | "any";
}

/** A non-negative decimal string no larger than `max` (bounds catch typos, not policy). */
const decimalUpTo = (max: number) =>
  z
    .string()
    .regex(/^\d+(\.\d{1,18})?$/)
    .refine((v) => Number(v) <= max, `at most ${max}`);

const modelParams = z.object({
  model: z.object({
    rateBase: decimalUpTo(0.5), // annual rate as a fraction: 0.0403 = 4.03%
    rateQuote: decimalUpTo(0.5),
    venueFeeBps: decimalUpTo(100),
    slippageAtDepthBps: decimalUpTo(500),
    fundingBpsPerYear: decimalUpTo(2000),
    bufferK: decimalUpTo(5),
    volatility: decimalUpTo(1),
    depositBps: z.number().int().min(500).max(1000),
  }),
  feeTiers: z
    .record(z.string().max(64), z.number().int().min(0).max(100))
    .refine((t) => t.standard !== undefined, "a standard tier is required")
    .refine((t) => Object.keys(t).length <= 50, "at most 50 tiers"),
});

const changeMeta = z.object({
  actor: z.string().min(1).max(200),
  reason: z.string().min(1).max(2000),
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
  apiKeyHashes,
}: PricingDeps): FastifyInstance {
  const app = Fastify({ logger });

  /** The caller's key when it is allowed, else null. */
  const apiKey = (headers: Record<string, unknown>): string | null => {
    const key = headers["x-api-key"];
    if (typeof key !== "string" || key.length < 8) return null;
    if (apiKeyHashes === "any") return key;
    return apiKeyHashes?.has(hashKey(key)) ? key : null;
  };
  const unauthenticated = {
    error: "UNAUTHENTICATED",
    message: "Send a valid API key in the X-Api-Key header.",
  };

  if (engine) {
    const deps: EngineDeps = { ...engine, config, clock, priceFeeds };

    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof Refusal) {
        return reply
          .code(err.status)
          .send({ error: err.code, message: err.message, ...err.detail });
      }
      // Log the short message only: viem errors carry the RPC URL, which may hold a provider key.
      app.log.error(
        { name: err instanceof Error ? err.name : "Error", message: shortMessage(err) },
        "quote request failed",
      );
      return reply
        .code(500)
        .send({ error: "INTERNAL", message: "Something went wrong; no quote was given." });
    });

    app.post("/quotes", async (req, reply) => {
      const key = apiKey(req.headers);
      if (!key) return reply.code(401).send(unauthenticated);
      return reply.code(201).send(await createQuote(deps, key, req.body));
    });

    app.get<{ Params: { id: string } }>("/quotes/:id", async (req, reply) => {
      const key = apiKey(req.headers);
      if (!key) return reply.code(401).send(unauthenticated);
      const q = UUID.test(req.params.id) ? await engine.quotes.get(req.params.id) : undefined;
      // A quote is visible only to the key that requested it.
      if (!q || q.apiKeyHash !== hashKey(key))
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
        const meta = changeMeta.safeParse(req.body);
        if (!parsed.success || !meta.success) {
          return reply.code(400).send({
            error: "INVALID_REQUEST",
            message: "Send params within their bounds, an actor and a reason for the change.",
            issues: [...(parsed.error?.issues ?? []), ...(meta.error?.issues ?? [])].map((i) => ({
              path: i.path.join("."),
              message: i.message,
            })),
          });
        }
        const version = await engine.params.set(parsed.data, meta.data.actor, meta.data.reason);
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
