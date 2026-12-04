/**
 * The public API, /v1 (Phase 4). One router enforces the spec, auth, limits, idempotency and
 * the error shape; each group of routes registers its operations on it.
 */
import type { FastifyError, FastifyInstance } from "fastify";
import type { PrismaClient } from "@certa/db";
import type { CertaConfig } from "@certa/config";
import type { EmailSender, WalletScreening } from "@certa/adapters";
import type { GoogleIdTokens, KybChecks, RequestLimiter, SecretBox } from "@certa/platform";
import { registerAccount } from "./account.js";
import { registerCustomers } from "./customers.js";
import { registerCancel, registerLimits, registerLocks, type LockChain } from "./locks.js";
import { registerDrawdowns } from "./drawdowns.js";
import { registerQuotes, type QuotingDeps } from "./quotes.js";
import {
  memorySignupLimiter,
  registerSandbox,
  type FaucetAlerts,
  type SandboxChain,
  type SignupLimiter,
} from "./sandbox.js";
import { registerSandboxMarket, type SandboxMarketDeps } from "./sandbox-market.js";
import { memoryIpLimiter, registerSite, type IpLimiter } from "./site.js";
import { registerWebhooks } from "./webhooks.js";
import { registerHedgeRules } from "./hedge-rules.js";
import { registerSandboxRules } from "./sandbox-rules.js";
import { registerDeliveries } from "./deliveries.js";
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
  /** Checks Google ID tokens for sign-in (GOOGLE_CLIENT_IDS). Unset: that route answers 503. */
  google?: GoogleIdTokens | null;
  /** Magic-link sign-in (CERTA_MAGIC_LINK=1). Default off: its two routes answer 503. */
  magicLink?: boolean;
  now?: () => Date;
  /** The quote engine. Null: quote and rate routes answer 503 (no signer or LockManager). */
  quoting: QuotingDeps | null;
  /** The contracts, for locks. Null: lock writes answer 503. */
  chain: LockChain | null;
  /** Seals secrets at rest (webhook secrets, sandbox wallet keys): CERTA_ENCRYPTION_KEY. */
  secretBox: SecretBox;
  /** The sandbox's chain (time travel, faucet). Null: those routes answer 503. */
  sandbox?: SandboxChain | null;
  /**
   * The simulated hedging market and who may change it (hedge demo). Unset: its routes answer
   * 422 NOT_AVAILABLE_IN_MODE.
   */
  sandboxMarket?: Omit<SandboxMarketDeps, "env">;
  /** Alerts when the faucet wallet runs low (Slack, email). Unset: none. */
  faucetAlerts?: FaucetAlerts | null;
  /**
   * Web origins that may call every route from a browser: the docs site's "Try it"
   * (default: the origin of `docsBase`). Customer-token routes accept any origin; the token
   * itself names the one it works from.
   */
  corsOrigins?: string[];
  /** Sandbox sign-ups per address (default: 5 an hour, in memory). */
  signups?: SignupLimiter;
  /** Waitlist and demo requests per address (default: 10 an hour, in memory). */
  siteInterests?: IpLimiter;
  /** Fail start-up when a spec operation has no handler (on once every group is in). */
  requireComplete?: boolean;
  /**
   * How long settle, cancel and time travel wait for the indexer to mirror a lock that was
   * confirmed from its managed receipt (default MIRROR_WAIT_MS, 25 s).
   */
  mirrorWaitMs?: number;
}

const NO_SANDBOX_MARKET: Omit<SandboxMarketDeps, "env"> = {
  market: null,
  venue: { name: "none", feeBps: 0, fundingBps: 0 },
  tokens: {},
};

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

  installCors(app, d.corsOrigins ?? [new URL(d.docsBase).origin]);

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
    google: d.google ?? null,
    magicLink: d.magicLink ?? false,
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
    mirrorWaitMs: d.mirrorWaitMs,
  };
  registerLocks(router, lockDeps);
  registerCancel(router, lockDeps);
  registerDrawdowns(router, lockDeps);
  registerLimits(router, lockDeps);
  registerWebhooks(router, { env: d.env, secretBox: d.secretBox });
  registerDeliveries(router);
  registerSandbox(router, {
    env: d.env,
    chain: d.sandbox ?? null,
    quoting: d.quoting,
    signups: d.signups ?? memorySignupLimiter(),
    alerts: d.faucetAlerts ?? null,
    mirrorWaitMs: d.mirrorWaitMs,
  });
  registerSandboxMarket(router, { env: d.env, ...(d.sandboxMarket ?? NO_SANDBOX_MARKET) });
  registerSite(router, { interests: d.siteInterests ?? memoryIpLimiter() });
  registerHedgeRules(router, { env: d.env, config: d.config });
  registerSandboxRules(router, { env: d.env, quoting: d.quoting, locks: lockDeps });

  if (d.requireComplete) {
    const missing = router.missing();
    if (missing.length > 0) throw new Error(`No handler for ${missing.join(", ")}`);
  }
  return router;
}

/**
 * Routes any web origin may call: the ones the Lock button widget calls with a customer token,
 * from the partner's own site, and the public waitlist and demo form (the website and apps).
 */
const ANY_ORIGIN_PATHS =
  /^\/v1\/(quotes|locks)(\/[0-9a-f-]{36})?$|^\/v1\/rates$|^\/v1\/site\/interest$/;

/**
 * CORS without a plugin: the trusted origins (the docs site) may call any route; any origin
 * may call the customer-token routes, where the token's own origin check decides, and the
 * public site form. Browsers
 * send no cookies cross-site here (no Allow-Credentials), so sessions stay first-party.
 */
function installCors(app: FastifyInstance, trusted: string[]) {
  const allowed = (origin: string | undefined, url: string) => {
    if (!origin) return false;
    const path = url.split("?")[0]!;
    return trusted.includes(origin) || ANY_ORIGIN_PATHS.test(path);
  };
  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (!allowed(origin, req.url)) return;
    void reply.header("Access-Control-Allow-Origin", origin!);
    void reply.header("Vary", "Origin");
    void reply.header("Access-Control-Expose-Headers", "Idempotent-Replayed, Retry-After");
    if (req.method === "OPTIONS") {
      void reply.header("Access-Control-Allow-Methods", "GET, POST, DELETE");
      void reply.header(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, Idempotency-Key, WeaveOS-Organisation, Certa-Organisation",
      );
      void reply.header("Access-Control-Max-Age", "600");
      return reply.code(204).send();
    }
  });
}
