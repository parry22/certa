import Fastify, { type FastifyInstance } from "fastify";
import type { CertaConfig } from "@certa/config";
import type { PriceFeed } from "@certa/adapters";
import { runHealthChecks } from "@certa/runtime";

export interface PricingDeps {
  config: CertaConfig;
  priceFeeds: PriceFeed[];
  logger?: boolean;
}

/**
 * Pricing engine (Phase 2 adds signed quotes). Phase 0: health only, which checks
 * that every configured price source answers.
 */
export function buildPricing({ config, priceFeeds, logger = false }: PricingDeps): FastifyInstance {
  const app = Fastify({ logger });

  app.get("/health", async (_req, reply) => {
    const checks = Object.fromEntries(
      priceFeeds.map((f) => [
        `feed:${f.source}`,
        async () => Boolean(await f.getPrice("USDC/EURC")),
      ]),
    );
    const report = await runHealthChecks("pricing", config, checks);
    return reply.code(report.status === "ok" ? 200 : 503).send(report);
  });

  return app;
}
