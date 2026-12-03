import { timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import type { CertaConfig } from "@certa/config";
import { adapterKinds, type Adapters } from "@certa/adapters";
import type { ReconciliationReviews, ReviewedRun } from "@certa/hedging";
import { runHealthChecks, type HealthCheck } from "@certa/runtime";
import { registerV1, type V1Deps } from "./v1/index.js";
import { newRequestId } from "./v1/router.js";

export interface ApiDeps {
  config: CertaConfig;
  /** The adapters actually wired in (createAdapters(config)), not the configured modes. */
  adapters: Adapters;
  checks: Record<string, HealthCheck>;
  logger?: boolean;
  /** Reconciliation runs for the admin review endpoints. Unset: those endpoints answer 503. */
  reviews?: ReconciliationReviews;
  /** Bearer token for /admin (ADMIN_API_TOKEN). Unset: every /admin call answers 503. */
  adminToken?: string;
  now?: () => Date;
  /** The public API. Unset: only health and admin are served (unit tests). */
  v1?: Omit<V1Deps, "env" | "config" | "email" | "kyb" | "screening" | "now">;
}

const reviewBody = z.object({
  /** Who signs off: a person, not a service. */
  actor: z.string().trim().min(1).max(200),
  /** Why the mismatch is understood and safe to close; kept in the audit log. */
  reason: z.string().trim().min(10).max(2000),
});

function sameToken(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const runJson = (r: ReviewedRun) => ({
  id: r.id,
  startedAt: r.startedAt.toISOString(),
  finishedAt: r.finishedAt.toISOString(),
  checked: r.checked,
  mismatches: r.mismatches,
  riskEventId: r.riskEventId,
  reviewedBy: r.reviewedBy,
  reviewReason: r.reviewReason,
  reviewedAt: r.reviewedAt?.toISOString() ?? null,
});

const UNPAUSE_NOTE =
  "Reviewed. The risk event is closed. New locks stay paused until ADMIN unpauses RiskManager on-chain.";

/**
 * Public API: /v1 (Phase 4), health, and the admin endpoints that close
 * a reconciliation mismatch after a person has reviewed it (until the admin console, Phase 10).
 */
export function buildApi({
  config,
  adapters,
  checks,
  logger = false,
  reviews,
  adminToken,
  now = () => new Date(),
  v1,
}: ApiDeps): FastifyInstance {
  const app = Fastify({
    logger,
    genReqId: newRequestId,
    bodyLimit: 256 * 1024,
  });
  // Every response says which request it answers, for support and logs.
  app.addHook("onRequest", async (req, reply) => {
    void reply.header("Request-Id", req.id);
  });
  if (v1) {
    registerV1(app, {
      ...v1,
      env: config.env,
      config,
      email: adapters.email,
      kyb: adapters.kyb,
      screening: adapters.walletScreening,
      now,
    });
  }

  /** Checks the admin token; answers and returns false when the call may not go on. */
  function admitted(req: FastifyRequest, reply: FastifyReply): boolean {
    if (!adminToken || !reviews) {
      void reply.code(503).send({
        error: "ADMIN_DISABLED",
        message: "Admin endpoints are off: set ADMIN_API_TOKEN.",
      });
      return false;
    }
    const given = req.headers.authorization?.replace(/^Bearer /, "");
    if (!sameToken(given, adminToken)) {
      void reply.code(401).send({ error: "UNAUTHORIZED", message: "Admin token required." });
      return false;
    }
    return true;
  }

  app.get("/admin/reconciliation/unreviewed", async (req, reply) => {
    if (!admitted(req, reply)) return reply;
    const runs = await reviews!.unreviewed();
    return { runs: runs.map(runJson) };
  });

  app.post<{ Params: { id: string } }>("/admin/reconciliation/:id/review", async (req, reply) => {
    if (!admitted(req, reply)) return reply;
    const body = reviewBody.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({
        error: "INVALID_REQUEST",
        message: "Send an actor and a reason of at least 10 characters.",
        issues: body.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    const res = await reviews!.review(req.params.id, { ...body.data, at: now() });
    switch (res.status) {
      case "not_found":
        return reply.code(404).send({ error: "NOT_FOUND", message: "No such run." });
      case "nothing_to_review":
        return reply
          .code(409)
          .send({ error: "NOTHING_TO_REVIEW", message: "That run had no mismatches." });
      case "already_reviewed":
        return reply.code(409).send({
          error: "ALREADY_REVIEWED",
          message: "That run was already reviewed.",
          run: runJson(res.run),
        });
      case "reviewed":
        req.log.info({ run: res.run.id, actor: body.data.actor }, "reconciliation reviewed");
        return { run: runJson(res.run), note: UNPAUSE_NOTE };
    }
  });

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
