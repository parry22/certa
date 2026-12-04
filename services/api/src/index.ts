import { Queue } from "bullmq";
import { loadConfig } from "@certa/config";
import { RedisMarketState, createAdapters, simOptionsFromEnv, systemClock } from "@certa/adapters";
import { createDb, pingDb, requireAppRole } from "@certa/db";
import { PrismaReconciliationStore } from "@certa/hedging";
import {
  GoogleIdTokens,
  RedisRequestLimiter,
  googleClientIds,
  secretBoxFor,
} from "@certa/platform";
import { createHealthRedis, createRedis, onShutdown, pingRedis } from "@certa/runtime";
import { buildApi, trustProxyFrom } from "./app.js";
import {
  faucetAlertsFromEnv,
  lockChainFromConfig,
  quotingFromEnv,
  sandboxChainFromConfig,
} from "./v1/wiring.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
await requireAppRole(db, config.env);
// Health-check client: fails fast while Redis is down instead of queueing the ping.
const redis = createHealthRedis(config.redisUrl);
const limits = createRedis(config.redisUrl);
// The mock KYB provider decides this long after a check starts: 5 seconds in the developer
// sandbox (decision X5), 5 minutes elsewhere. Only the API reads it: the decision time is part
// of the case id the keeper polls.
const mockKybDelay =
  process.env.CERTA_MOCK_KYB_DELAY_SECONDS || (config.env === "sandbox" ? "5" : undefined);
// The simulated hedging market (sim adapters, sandbox only) is shared through Redis with the
// keeper and the hedger, so quotes, on-chain pushes and hedge fills see one market.
const sim =
  config.adapters.priceFeed === "sim" ? simOptionsFromEnv(process.env, config.pricing.model) : null;
const adapters = createAdapters(config, {
  ...(mockKybDelay ? { mockKybApproveAfterMs: Number(mockKybDelay) * 1000 } : {}),
  ...(sim ? { sim: { ...sim, state: new RedisMarketState(limits, systemClock) } } : {}),
});
const quoting = quotingFromEnv(config, adapters, db, limits);
// Google sign-in for the apps: the OAuth client ids whose ID tokens are accepted.
const googleIds = googleClientIds(process.env.GOOGLE_CLIENT_IDS);
// On-demand reconciliation runs go to the risk worker (it forwards to the hedger while venues
// are mocks).
const riskQueue = new Queue("risk", { connection: { url: config.redisUrl } });
const sandbox = sandboxChainFromConfig(config);
const app = buildApi({
  config,
  adapters,
  checks: { db: () => pingDb(db), redis: () => pingRedis(redis) },
  logger: true,
  // Behind Coolify's proxy, so rate limits and sign-up limits count the client, not the proxy.
  trustProxy: trustProxyFrom(process.env.API_TRUST_PROXY),
  reviews: new PrismaReconciliationStore(db),
  requestReconciliation: async () => {
    const job = await riskQueue.add("reconcile", {}, { removeOnComplete: 100, removeOnFail: 100 });
    return job.id ?? "";
  },
  ...(process.env.ADMIN_API_TOKEN ? { adminToken: process.env.ADMIN_API_TOKEN } : {}),
  market: adapters.market,
  v1: {
    sandboxMarket: {
      market: adapters.market,
      venue: {
        name: adapters.fxVenue.name,
        feeBps: Number(sim?.venue.feeBps ?? 0n),
        fundingBps: sim?.venue.fundingBps ?? 0,
      },
      // Operators only: the market is shared by every sandbox user.
      tokens: {
        admin: process.env.ADMIN_API_TOKEN || undefined,
        ops: process.env.SANDBOX_OPS_TOKEN || undefined,
      },
    },
    db,
    limiter: new RedisRequestLimiter(limits),
    docsBase: process.env.CERTA_DOCS_URL || "https://docs.certa.example",
    appUrl: process.env.CERTA_APP_URL || "http://localhost:3000",
    google: googleIds.length > 0 ? new GoogleIdTokens({ clientIds: googleIds }) : null,
    // Off unless asked for: Google sign-in replaced it, and nothing sends its email.
    magicLink: process.env.CERTA_MAGIC_LINK === "1",
    quoting,
    chain: lockChainFromConfig(config),
    sandbox,
    // Pages through the risk alerts' channels when the faucet wallet runs low.
    faucetAlerts: sandbox
      ? faucetAlertsFromEnv(config, adapters.email, limits, (msg, err) =>
          app.log.error({ err }, msg),
        )
      : null,
    ...(process.env.CERTA_CORS_ORIGINS
      ? { corsOrigins: process.env.CERTA_CORS_ORIGINS.split(",").map((o) => o.trim()) }
      : {}),
    secretBox: secretBoxFor(config.env, process.env.CERTA_ENCRYPTION_KEY ?? ""),
  },
});
if (googleIds.length === 0) {
  app.log.warn("Google sign-in disabled: set GOOGLE_CLIENT_IDS to the apps' OAuth client ids.");
}
if (!quoting) {
  app.log.warn(
    "Quotes disabled: set PRICER_PRIVATE_KEY and deploy LockManager (contracts/deployments) to enable them.",
  );
}

onShutdown(app.log, async () => {
  await app.close();
  await riskQueue.close();
  await db.$disconnect();
  redis.disconnect();
  limits.disconnect();
});

// HOST=0.0.0.0 inside a container; loopback by default.
await app.listen({ host: process.env.HOST ?? "127.0.0.1", port: Number(process.env.PORT ?? 4000) });
