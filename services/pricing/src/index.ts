import { loadConfig } from "@certa/config";
import { createAdapters, systemClock } from "@certa/adapters";
import { createDb } from "@certa/db";
import { createRedis, onShutdown } from "@certa/runtime";
import type { Address, Hex } from "viem";
import { buildPricing } from "./app.js";
import { RedisRateLimiter } from "./limits.js";
import { MemoryRiskReader, chainRiskReader } from "./risk.js";
import { createSigner } from "./signer.js";
import { PrismaParamsStore, PrismaQuoteStore, defaultParams } from "./stores.js";

/** Anvil's well-known account 0: a public test key, only ever used on the local chain. */
const ANVIL_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const config = loadConfig();
const { priceFeeds, fxVenue } = createAdapters(config);
const db = createDb(config.databaseUrl);
const redis = createRedis(config.redisUrl);

const pricerKey = (process.env.PRICER_PRIVATE_KEY ??
  (config.env === "local" ? ANVIL_KEY_0 : undefined)) as Hex | undefined;
const lockManager = config.contracts.LockManager as Address | undefined;

const engine =
  pricerKey && lockManager
    ? {
        venue: fxVenue,
        risk: config.contracts.RiskManager ? chainRiskReader(config) : new MemoryRiskReader(config),
        signer: createSigner(pricerKey, config.chain.id, lockManager),
        limiter: new RedisRateLimiter(redis, config.pricing.quotesPerMinutePerKey),
        params: new PrismaParamsStore(db, defaultParams(config)),
        quotes: new PrismaQuoteStore(db),
      }
    : undefined;

const app = buildPricing({
  config,
  priceFeeds,
  clock: systemClock,
  logger: true,
  engine,
  adminToken: process.env.PRICING_ADMIN_TOKEN,
});
if (!engine) {
  app.log.warn(
    "Quotes disabled: set PRICER_PRIVATE_KEY and deploy LockManager (contracts/deployments) to enable them.",
  );
}

onShutdown(app.log, async () => {
  await app.close();
  await db.$disconnect();
  redis.disconnect();
});

await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT ?? 4001) });
