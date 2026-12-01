import Fastify, { type FastifyInstance } from "fastify";
import type { CertaConfig } from "@certa/config";
import { ADAPTERS } from "@certa/config";
import { runHealthChecks, type HealthCheck } from "@certa/runtime";

export interface ApiDeps {
  config: CertaConfig;
  checks: Record<string, HealthCheck>;
  logger?: boolean;
}

/**
 * Public API (Phase 4 adds /v1 endpoints). Phase 0: health only.
 */
export function buildApi({ config, checks, logger = false }: ApiDeps): FastifyInstance {
  const app = Fastify({ logger });

  app.get("/health", async (_req, reply) => {
    const report = await runHealthChecks("api", config, checks);
    const adapters = Object.fromEntries(ADAPTERS.map((a) => [a, config.adapters[a]]));
    return reply
      .code(report.status === "ok" ? 200 : 503)
      .send({ ...report, adapters, chainId: config.chain.id });
  });

  return app;
}
