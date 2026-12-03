import { loadConfig, mockPricesAllowed } from "@certa/config";
import { createAdapters, systemClock } from "@certa/adapters";
import { createDb, requireAppRole } from "@certa/db";
import { createRedis, onShutdown } from "@certa/runtime";
import type { Address, Hex } from "viem";
import { buildPricing } from "./app.js";
import {
  RedisRateLimiter,
  MemoryRiskReader,
  chainRiskReader,
  createSigner,
  PrismaParamsStore,
  PrismaQuoteStore,
  defaultParams,
} from "@certa/quoting";

/** Anvil's well-known account 0: a public test key, only ever used on the local chain. */
const ANVIL_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const config = loadConfig();
const { priceFeeds, fxVenue } = createAdapters(config);
const db = createDb(config.databaseUrl);
await requireAppRole(db, config.env);
const redis = createRedis(config.redisUrl);

const pricerKey = (process.env.PRICER_PRIVATE_KEY ||
  (config.env === "local" ? ANVIL_KEY_0 : undefined)) as Hex | undefined;
const lockManager = config.contracts.LockManager as Address | undefined;

// Mock prices are scripted, not market prices: sign quotes on them only where no real money
// exists (local runs and the sandbox deployment on Arc testnet; decision 2026-12-03).
if (config.adapters.priceFeed === "mock" && !mockPricesAllowed(config) && pricerKey) {
  throw new Error(
    `Refusing to sign quotes on mock price feeds in ${config.env} (deployment ${config.deployment}, chain ${config.chain.id}): only local runs and the sandbox deployment on Arc testnet may. Set CERTA_ADAPTER_PRICE_FEED=real.`,
  );
}

// Which API keys may request quotes. Local runs accept any key; elsewhere only the listed
// hashes (none listed: every request is refused).
const apiKeyHashes =
  config.env === "local" && !process.env.PRICING_API_KEY_HASHES
    ? ("any" as const)
    : new Set(
        (process.env.PRICING_API_KEY_HASHES ?? "")
          .split(",")
          .map((h) => h.trim().toLowerCase())
          .filter((h) => /^[0-9a-f]{64}$/.test(h)),
      );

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
  apiKeyHashes,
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
