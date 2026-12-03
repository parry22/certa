import { describe, expect, it } from "vitest";
import { loadConfig, type CertaConfig } from "@certa/config";
import type { Adapters } from "@certa/adapters";
import type { PrismaClient } from "@certa/db";
import type { Redis } from "ioredis";
import { faucetAmountsFromEnv } from "./sandbox.js";
import { quotingFromEnv, sandboxChainFromConfig } from "./wiring.js";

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

describe("sandbox partner activation (FeeRouter.setPartner)", () => {
  const contracts = {
    ...base.contracts,
    LockManager: "0x0000000000000000000000000000000000000001",
    Settlement: "0x0000000000000000000000000000000000000002",
    FeeRouter: "0x0000000000000000000000000000000000000003",
  };
  const chain = (over: Partial<CertaConfig>, env: Record<string, string> = {}) =>
    sandboxChainFromConfig({ ...base, contracts, ...over }, env);

  it("is on only for a local run of the sandbox deployment, whose deployer key the API holds", () => {
    expect(chain({ env: "local", deployment: "sandbox" })?.activatePartner).toBeTypeOf("function");
    expect(chain({ env: "local", deployment: "sandbox" })?.faucetAddress).toMatch(/^0x/);
  });

  it("is on in the hosted sandbox with SANDBOX_PARTNER_ADMIN_PRIVATE_KEY, never on main", () => {
    const hostedConfig = {
      env: "sandbox",
      deployment: "sandbox",
      chain: { ...base.chain, id: 5042002 },
    } as const;
    const keys = { FAUCET_PRIVATE_KEY: KEY, SANDBOX_TIME_TRAVEL_PRIVATE_KEY: KEY };
    expect(
      chain(hostedConfig, { ...keys, SANDBOX_PARTNER_ADMIN_PRIVATE_KEY: KEY })?.activatePartner,
    ).toBeTypeOf("function");
    expect(
      chain({ env: "local", deployment: "main" }, { SANDBOX_PARTNER_ADMIN_PRIVATE_KEY: KEY })
        ?.activatePartner,
    ).toBeNull();
  });

  it("is off on the main deployment and on a hosted sandbox without the partner key", () => {
    expect(chain({ env: "local", deployment: "main" })?.activatePartner).toBeNull();
    const hosted = chain(
      { env: "sandbox", deployment: "sandbox", chain: { ...base.chain, id: 5042002 } },
      { FAUCET_PRIVATE_KEY: KEY, SANDBOX_TIME_TRAVEL_PRIVATE_KEY: KEY },
    );
    expect(hosted).not.toBeNull();
    expect(hosted!.activatePartner).toBeNull();
    const noRouter = Object.fromEntries(
      Object.entries(contracts).filter(([name]) => name !== "FeeRouter"),
    );
    expect(
      sandboxChainFromConfig({ ...base, contracts: noRouter, deployment: "sandbox" }, {})
        ?.activatePartner,
    ).toBeNull();
  });
});

describe("faucetAmountsFromEnv", () => {
  it("defaults to 15 USDC, 15 EURC on request and 300 USDC a day", () => {
    expect(faucetAmountsFromEnv({})).toEqual({
      usdc: 15_000_000n,
      eurc: 15_000_000n,
      dailyUsdc: 300_000_000n,
    });
  });

  it("reads overrides and refuses anything but a positive whole number", () => {
    expect(faucetAmountsFromEnv({ SANDBOX_FAUCET_DAILY_USDC_MINOR: "100000000" }).dailyUsdc).toBe(
      100_000_000n,
    );
    expect(() => faucetAmountsFromEnv({ SANDBOX_FAUCET_USDC_MINOR: "0" })).toThrow(/positive/);
    expect(() => faucetAmountsFromEnv({ SANDBOX_FAUCET_USDC_MINOR: "1.5" })).toThrow(/positive/);
  });
});
