import Fastify, { type FastifyInstance } from "fastify";
import type { CertaConfig } from "@certa/config";
import { adapterKinds, type Adapters } from "@certa/adapters";
import { runHealthChecks, type HealthCheck } from "@certa/runtime";

export interface ApiDeps {
  config: CertaConfig;
  /** The adapters actually wired in (createAdapters(config)), not the configured modes. */
  adapters: Adapters;
  checks: Record<string, HealthCheck>;
  logger?: boolean;
}

/**
 * Public API (Phase 4 adds /v1 endpoints). Phase 0: health only.
 */
export function buildApi({ config, adapters, checks, logger = false }: ApiDeps): FastifyInstance {
  const app = Fastify({ logger });

  app.get("/health", async (_req, reply) => {
    // Report what is wired in, and fail on any adapter that is a not-configured stub
    // (configured "real" before a real adapter exists): see docs/decisions.md.
    const kinds = adapterKinds(adapters);
    const adapterChecks = Object.fromEntries(
      Object.entries(kinds).map(([name, kind]) => [`adapter:${name}`, async () => kind !== "stub"]),
    );
    const report = await runHealthChecks("api", config, { ...checks, ...adapterChecks });
    return reply
      .code(report.status === "ok" ? 200 : 503)
      .send({ ...report, adapters: kinds, chainId: config.chain.id });
  });

  return app;
}
