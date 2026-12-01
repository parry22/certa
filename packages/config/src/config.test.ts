import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, publicConfig } from "./index.js";

const base = { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" };

describe("loadConfig", () => {
  it("defaults to local with mocks for every adapter", () => {
    const c = loadConfig(base);
    expect(c.env).toBe("local");
    expect(c.chain.id).toBe(31337);
    expect(Object.values(c.adapters).every((m) => m === "mock")).toBe(true);
  });

  it("uses Arc testnet for sandbox and staging", () => {
    for (const env of ["sandbox", "staging"]) {
      const c = loadConfig({ ...base, CERTA_ENV: env });
      expect(c.chain.id).toBe(5042002);
      expect(c.chain.rpcUrl).toBe("https://rpc.testnet.arc.io");
      expect(c.tokens.USDC.address).toBe("0x3600000000000000000000000000000000000000");
      expect(c.tokens.EURC.address).toBe("0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a");
    }
  });

  it("carries the brief's v1 risk defaults as exact minor units", () => {
    const { risk, fees } = loadConfig(base);
    expect(BigInt(risk.maxPerLockUsdcMinor)).toBe(50_000_000_000n);
    expect(BigInt(risk.maxPerCustomerUsdcMinor)).toBe(250_000_000_000n);
    expect(BigInt(risk.maxNetPerPairUsdcMinor)).toBe(1_000_000_000_000n);
    expect(risk.maxPoolUtilisationBps).toBe(6000);
    expect(risk.poolWithdrawNoticeDays).toBe(7);
    expect(fees.defaultBps).toBe(30);
  });

  it("switches a single adapter to real by env alone", () => {
    const c = loadConfig({ ...base, CERTA_ADAPTER_FX_VENUE: "real" });
    expect(c.adapters.fxVenue).toBe("real");
    expect(c.adapters.priceFeed).toBe("mock");
  });

  it("rejects an invalid adapter mode", () => {
    expect(() => loadConfig({ ...base, CERTA_ADAPTER_KYB: "live" })).toThrow(ConfigError);
  });

  it("renames the product from one value", () => {
    expect(loadConfig({ ...base, CERTA_PRODUCT_NAME: "Fixa" }).productName).toBe("Fixa");
  });

  it("locks production unless ALLOW_MAINNET=true", () => {
    expect(() => loadConfig({ ...base, CERTA_ENV: "production" })).toThrow(/locked/);
  });

  it("uses Arc mainnet values once unlocked", () => {
    const c = loadConfig({ ...base, CERTA_ENV: "production", ALLOW_MAINNET: "true" });
    expect(c.chain.id).toBe(5042);
    expect(c.tokens.EURC.address).toBe("0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1");
  });

  it("rejects unknown environments and missing infra URLs", () => {
    expect(() => loadConfig({ ...base, CERTA_ENV: "prod" })).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/databaseUrl/);
  });

  it("loads deployed contract addresses for the environment's chain", () => {
    const c = loadConfig({ ...base, CERTA_ENV: "sandbox" });
    expect(c.contracts.Hello).toBe("0x1e27507B4a0CB0C1b39938f7bF2bb244BdFD5ABC");
    expect(c.contracts.LockManager).toBe("0x31A17F05f5E79A4bAf2644a56D011EDA85B91441");
    expect(c.contracts.Settlement).toBe("0x7320f85922305973E0219B0188c6c4e41c9B95C8");
    expect(loadConfig(base).contracts).toEqual({});
  });

  it("publicConfig leaks no connection strings", () => {
    const pub = JSON.stringify(publicConfig(loadConfig(base)));
    expect(pub).not.toContain("postgresql://");
    expect(pub).not.toContain("redis://");
  });
});
