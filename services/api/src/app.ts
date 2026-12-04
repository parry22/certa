import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import type { CertaConfig } from "@certa/config";
import { adapterKinds, type Adapters, type SimMarket } from "@certa/adapters";
import type { ReconciliationReviews, ReviewedRun } from "@certa/hedging";
import { runHealthChecks, type HealthCheck } from "@certa/runtime";
import { registerV1, type V1Deps } from "./v1/index.js";
import { newRequestId } from "./v1/router.js";
import { SITE_INTEREST_KINDS, decodeCursor, listSiteInterest } from "./v1/site.js";

export interface ApiDeps {
  config: CertaConfig;
  /** The adapters actually wired in (createAdapters(config)), not the configured modes. */
  adapters: Adapters;
  checks: Record<string, HealthCheck>;
  logger?: boolean;
  /**
   * The simulated hedging market (sim adapters). /health reports its live price source: degraded
   * when the public EUR/USD source has not answered lately (the last price is kept).
   */
  market?: SimMarket | null;
  /** Reconciliation runs for the admin review endpoints. Unset: those endpoints answer 503. */
  reviews?: ReconciliationReviews;
  /** Bearer token for /admin (ADMIN_API_TOKEN). Unset: every /admin call answers 503. */
  adminToken?: string;
  /**
   * Queues an on-demand reconciliation (the risk worker's "reconcile" job; with mock venues it
   * forwards to the hedger) and returns the job id. Unset: POST /admin/reconciliation/run 503s.
   */
  requestReconciliation?: () => Promise<string>;
  now?: () => Date;
  /**
   * Which proxies may set X-Forwarded-For (Fastify's `trustProxy`): a comma list of proxy
   * addresses and CIDRs. Unset: none, and `req.ip` is the connecting address. Never `true`:
   * anyone could then pick the address the rate limits count by. See trustProxyFrom.
   */
  trustProxy?: string | false;
  /** The public API. Unset: only health and admin are served (unit tests). */
  v1?: Omit<V1Deps, "env" | "config" | "email" | "kyb" | "screening" | "now">;
}

const reviewBody = z.object({
  /** Who signs off: a person, not a service. */
  actor: z.string().trim().min(1).max(200),
  /** Why the mismatch is understood and safe to close; kept in the audit log. */
  reason: z.string().trim().min(10).max(2000),
});

const siteInterestQuery = z
  .object({
    kind: z.enum(SITE_INTEREST_KINDS).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().max(100).optional(),
  })
  .strict();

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

/** Names proxy-addr accepts for groups of private addresses. */
const PROXY_RANGES = new Set(["loopback", "linklocal", "uniquelocal"]);

function proxyEntryOk(entry: string): boolean {
  if (PROXY_RANGES.has(entry)) return true;
  const [addr = "", bits, extra] = entry.split("/");
  const v = isIP(addr);
  if (!v || extra !== undefined) return false;
  if (bits === undefined) return true;
  if (!/^\d+$/.test(bits)) return false;
  const n = Number(bits);
  // A /0 trusts every address, which is `true` in disguise.
  return n >= 1 && n <= (v === 4 ? 32 : 128);
}

/**
 * Parse API_TRUST_PROXY for Fastify's `trustProxy`. Unset or empty: trust no proxy. Otherwise a
 * comma list of the proxies' addresses or CIDRs (or loopback, linklocal, uniquelocal), whose
 * X-Forwarded-For is believed. "true", catch-all ranges and hop counts are refused: Fastify
 * ignores a hop count for `req.ip`, since it cannot check who the nearest peer is.
 */
export function trustProxyFrom(raw: string | undefined): string | false {
  const v = (raw ?? "").trim();
  if (v === "") return false;
  const entries = v
    .split(",")
    .map((e) => e.trim())
    .filter((e) => e !== "");
  const bad = entries.find((e) => !proxyEntryOk(e));
  if (bad !== undefined || entries.length === 0) {
    throw new Error(
      `API_TRUST_PROXY must be a comma list of the proxy's addresses or CIDRs; "${bad ?? v}" is not one. Never trust every address.`,
    );
  }
  return entries.join(",");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  requestReconciliation,
  now = () => new Date(),
  trustProxy = false,
  market = null,
  v1,
}: ApiDeps): FastifyInstance {
  const app = Fastify({
    logger,
    genReqId: newRequestId,
    bodyLimit: 256 * 1024,
    trustProxy,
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

  /**
   * Checks the admin token; answers and returns false when the call may not go on. `ready`:
   * whether what the route reads is wired in (unit tests leave parts out).
   */
  function admitted(req: FastifyRequest, reply: FastifyReply, ready = !!reviews): boolean {
    if (!adminToken || !ready) {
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

  // An on-demand run (Phase 3: daily and on demand). Answers once queued; the result shows up
  // in /admin/reconciliation/unreviewed if it finds a mismatch.
  app.post("/admin/reconciliation/run", async (req, reply) => {
    if (!admitted(req, reply, !!requestReconciliation)) return reply;
    const job = await requestReconciliation!();
    req.log.info({ job }, "reconciliation requested");
    return reply.code(202).send({ queued: true, job });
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
    // Run ids are UUIDs: anything else is no run (Postgres would refuse it as a uuid, a 500).
    if (!UUID.test(req.params.id)) {
      return reply.code(404).send({ error: "NOT_FOUND", message: "No such run." });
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

  // Waitlist and demo requests (decision W8), newest first, until the admin console (Phase 10).
  app.get("/admin/site-interest", async (req, reply) => {
    if (!admitted(req, reply, !!v1)) return reply;
    const q = siteInterestQuery.safeParse(req.query);
    const afterId = q.success && q.data.cursor !== undefined ? decodeCursor(q.data.cursor) : null;
    if (!q.success || (q.data.cursor !== undefined && !afterId)) {
      return reply.code(400).send({
        error: "INVALID_REQUEST",
        message: `Query: kind (${SITE_INTEREST_KINDS.join(", ")}), limit (1–200), cursor (from nextCursor).`,
        issues: q.success
          ? [{ path: "cursor", message: "Not a cursor this endpoint gave." }]
          : q.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    return listSiteInterest(v1!.db, {
      limit: q.data.limit,
      ...(q.data.kind ? { kind: q.data.kind } : {}),
      ...(afterId ? { afterId } : {}),
    });
  });

  app.get("/health", async (_req, reply) => {
    // Report what is wired in, and fail on any adapter that is a not-configured stub
    // (configured "real" before a real adapter exists): see docs/decisions.md.
    const kinds = adapterKinds(adapters);
    const adapterChecks = Object.fromEntries(
      Object.entries(kinds).map(([name, kind]) => [`adapter:${name}`, async () => kind !== "stub"]),
    );
    const report = await runHealthChecks("api", config, { ...checks, ...adapterChecks });
    // Reported, never failed on: the simulated market keeps quoting on its last price.
    const h = market ? await market.health().catch(() => null) : null;
    const sim = market
      ? {
          market: {
            kind: "sim",
            status: h?.status ?? "degraded",
            source: h?.source ?? "unreadable",
            fetchedAt: h?.fetchedAt ? new Date(h.fetchedAt).toISOString() : null,
            lastError: h ? h.lastError : "the shared market state could not be read",
          },
        }
      : {};
    return reply
      .code(report.status === "ok" ? 200 : 503)
      .send({ ...report, adapters: kinds, chainId: config.chain.id, ...sim });
  });

  return app;
}
