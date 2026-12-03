import { describe, expect, it } from "vitest";
import { loadConfig, type CertaConfig } from "@certa/config";
import type { Adapters } from "@certa/adapters";
import type { PrismaClient } from "@certa/db";
import type { Redis } from "ioredis";
import { quotingFromEnv } from "./wiring.js";

// Decision 2026-12-03: quotes may be signed on mock prices only in local runs and in the sandbox
// deployment on Arc testnet. The check runs before the database or Redis is used.
const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const base = loadConfig({
  CERTA_ENV: "local",
  DATABASE_URL: "postgresql://x",
  REDIS_URL: "redis://x",
});
const adapters = { priceFeeds: [] } as unknown as Adapters;
const db = {} as PrismaClient;
const redis = {} as Redis;

function cfg(over: Partial<CertaConfig>): CertaConfig {
  return {
    ...base,
    ...over,
    adapters: { ...base.adapters, priceFeed: "mock" },
    contracts: { ...base.contracts, LockManager: "0x0000000000000000000000000000000000000001" },
  };
}

describe("quotingFromEnv with mock prices", () => {
  it("signs in the sandbox deployment on Arc testnet", () => {
    const c = cfg({
      env: "sandbox",
      deployment: "sandbox",
      chain: { ...base.chain, id: 5042002 },
    });
    expect(quotingFromEnv(c, adapters, db, redis, { PRICER_PRIVATE_KEY: KEY })).not.toBeNull();
  });

  it("refuses the main deployment in the sandbox environment", () => {
    const c = cfg({ env: "sandbox", deployment: "main", chain: { ...base.chain, id: 5042002 } });
    expect(() => quotingFromEnv(c, adapters, db, redis, { PRICER_PRIVATE_KEY: KEY })).toThrow(
      /Refusing to sign quotes on mock price feeds/,
    );
  });

  it("refuses staging", () => {
    const c = cfg({ env: "staging", deployment: "sandbox", chain: { ...base.chain, id: 5042002 } });
    expect(() => quotingFromEnv(c, adapters, db, redis, { PRICER_PRIVATE_KEY: KEY })).toThrow(
      /Refusing to sign quotes on mock price feeds/,
    );
  });
});
