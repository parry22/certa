/**
 * The public API, /v1 (Phase 4). One router enforces the spec, auth, limits, idempotency and
 * the error shape; each group of routes registers its operations on it.
 */
import type { FastifyError, FastifyInstance } from "fastify";
import type { PrismaClient } from "@certa/db";
import type { CertaConfig } from "@certa/config";
import type { EmailSender, WalletScreening } from "@certa/adapters";
import type { KybChecks, RequestLimiter, SecretBox } from "@certa/platform";
import { registerAccount } from "./account.js";
import { registerCustomers } from "./customers.js";
import { registerCancel, registerLimits, registerLocks, type LockChain } from "./locks.js";
import { registerQuotes, type QuotingDeps } from "./quotes.js";
import { registerWebhooks } from "./webhooks.js";
import { ApiError, errorBody } from "./errors.js";
import { V1Router } from "./router.js";

export interface V1Deps {
  db: PrismaClient;
  env: string;
  config: CertaConfig;
  limiter: RequestLimiter;
  email: EmailSender;
  kyb: KybChecks;
  screening: WalletScreening;
  /** Base of the error docs links (CERTA_DOCS_URL). */
  docsBase: string;
  /** Base of the sign-in link in emails (CERTA_APP_URL). */
  appUrl: string;
  now?: () => Date;
  /** The quote engine. Null: quote and rate routes answer 503 (no signer or LockManager). */
  quoting: QuotingDeps | null;
  /** The contracts, for locks. Null: lock writes answer 503. */
  chain: LockChain | null;
  /** Seals secrets at rest (webhook secrets, sandbox wallet keys): CERTA_ENCRYPTION_KEY. */
  secretBox: SecretBox;
  /** Fail start-up when a spec operation has no handler (on once every group is in). */
  requireComplete?: boolean;
}

export function registerV1(app: FastifyInstance, d: V1Deps): V1Router {
  const now = d.now ?? (() => new Date());
  const secureCookies = d.env !== "local";
  const router = new V1Router(app, {
    db: d.db,
    env: d.env,
    now,
    limiter: d.limiter,
    docsBase: d.docsBase,
    secureCookies,
  });

  // An empty JSON body (a DELETE from curl with a content type) is no body, not an error.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, raw, done) => {
    const text = (raw as string).trim();
    if (text === "") return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      done(new ApiError(400, "INVALID_REQUEST", "The body is not valid JSON."), undefined);
    }
  });

  app.setErrorHandler((e: FastifyError, req, reply) => {
    if (e instanceof ApiError) return router.sendError(reply, e, req.id);
    const status = e.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      // The spec documents 400 for every malformed request: too large, wrong type, bad JSON.
      const message =
        status === 413
          ? "The body is too large."
          : status === 415
            ? "Send JSON: Content-Type: application/json."
            : e.message;
      const err = new ApiError(400, "INVALID_REQUEST", message);
      return reply.code(400).send(errorBody(err, req.id, d.docsBase));
    }
    return router.sendError(reply, e, req.id);
  });

  app.setNotFoundHandler((req, reply) =>
    reply
      .code(404)
      .send(
        errorBody(
          new ApiError(404, "NOT_FOUND", `No route ${req.method} ${req.url.split("?")[0]}.`),
          req.id,
          d.docsBase,
        ),
      ),
  );

  registerAccount(router, {
    env: d.env,
    email: d.email,
    appUrl: d.appUrl,
    secureCookies,
  });

  registerQuotes(router, d.quoting);
  registerCustomers(router, {
    env: d.env,
    kyb: d.kyb,
    screening: d.screening,
    secretBox: d.secretBox,
  });
  const lockDeps = {
    env: d.env,
    chain: d.chain,
    secretBox: d.secretBox,
    config: d.config,
    quoting: d.quoting,
  };
  registerLocks(router, lockDeps);
  registerCancel(router, lockDeps);
  registerLimits(router, lockDeps);
  registerWebhooks(router, { env: d.env, secretBox: d.secretBox });

  if (d.requireComplete) {
    const missing = router.missing();
    if (missing.length > 0) throw new Error(`No handler for ${missing.join(", ")}`);
  }
  return router;
}
