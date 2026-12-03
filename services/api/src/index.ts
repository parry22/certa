import { loadConfig } from "@certa/config";
import { createAdapters } from "@certa/adapters";
import { createDb, pingDb, requireAppRole } from "@certa/db";
import { PrismaReconciliationStore } from "@certa/hedging";
import { RedisRequestLimiter, secretBoxFor } from "@certa/platform";
import { createHealthRedis, createRedis, onShutdown, pingRedis } from "@certa/runtime";
import { buildApi } from "./app.js";
import { lockChainFromConfig, quotingFromEnv } from "./v1/wiring.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
await requireAppRole(db, config.env);
// Health-check client: fails fast while Redis is down instead of queueing the ping.
const redis = createHealthRedis(config.redisUrl);
const limits = createRedis(config.redisUrl);
// The mock KYB provider decides this long after a check starts (default 5 minutes). Only the
// API reads it: the decision time is part of the case id the keeper polls.
const mockKybDelay = process.env.CERTA_MOCK_KYB_DELAY_SECONDS;
const adapters = createAdapters(
  config,
  mockKybDelay ? { mockKybApproveAfterMs: Number(mockKybDelay) * 1000 } : {},
);
const quoting = quotingFromEnv(config, adapters, db, limits);
const app = buildApi({
  config,
  adapters,
  checks: { db: () => pingDb(db), redis: () => pingRedis(redis) },
  logger: true,
  reviews: new PrismaReconciliationStore(db),
  ...(process.env.ADMIN_API_TOKEN ? { adminToken: process.env.ADMIN_API_TOKEN } : {}),
  v1: {
    db,
    limiter: new RedisRequestLimiter(limits),
    docsBase: process.env.CERTA_DOCS_URL || "https://docs.certa.example",
    appUrl: process.env.CERTA_APP_URL || "http://localhost:3000",
    quoting,
    chain: lockChainFromConfig(config),
    secretBox: secretBoxFor(config.env, process.env.CERTA_ENCRYPTION_KEY ?? ""),
  },
});
if (!quoting) {
  app.log.warn(
    "Quotes disabled: set PRICER_PRIVATE_KEY and deploy LockManager (contracts/deployments) to enable them.",
  );
}

onShutdown(app.log, async () => {
  await app.close();
  await db.$disconnect();
  redis.disconnect();
  limits.disconnect();
});

await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT ?? 4000) });
