import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  ConfigError,
  DEFAULT_PRODUCT_NAME,
  loadConfig,
  localDeploymentsFile,
  mockPricesAllowed,
  productName,
  publicConfig,
} from "./index.js";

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

  it("reads RPC fallbacks for reads from CERTA_RPC_FALLBACK_URLS, none by default", () => {
    expect(loadConfig({ ...base, CERTA_ENV: "sandbox" }).chain.rpcFallbackUrls).toBeUndefined();
    const c = loadConfig({
      ...base,
      CERTA_ENV: "sandbox",
      CERTA_RPC_FALLBACK_URLS: " https://a.example/rpc, https://b.example/rpc ,",
    });
    expect(c.chain.rpcUrl).toBe("https://rpc.testnet.arc.io");
    expect(c.chain.rpcFallbackUrls).toEqual(["https://a.example/rpc", "https://b.example/rpc"]);
  });

  it("carries the brief's v1 risk defaults as exact minor units", () => {
    const { risk, fees } = loadConfig(base);
    expect(BigInt(risk.maxPerLockUsdcMinor)).toBe(100_000_000_000n);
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

  it("names the product WeaveOS by default", () => {
    expect(DEFAULT_PRODUCT_NAME).toBe("WeaveOS");
    expect(loadConfig(base).productName).toBe("WeaveOS");
    expect(productName({})).toBe("WeaveOS");
  });

  it("renames the product from one value", () => {
    expect(loadConfig({ ...base, CERTA_PRODUCT_NAME: "Fixa" }).productName).toBe("Fixa");
    expect(productName({ CERTA_PRODUCT_NAME: "Fixa" })).toBe("Fixa");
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
    // v1.2 testnet deploy (2026-12-02).
    expect(c.contracts.LockManager).toBe("0x617F906e5Cbf1481af3Ac1c295672dB3e5E28FeD");
    expect(c.contracts.Settlement).toBe("0xE549BB68c122789c2951feD2c55AECAD8cFeeED4");
    expect(c.contracts.HedgeVault).toBe("0x636c008F47aed46550A4B2183ae33411c423371B");
    expect(loadConfig(base, { localDeploymentsFile: null }).contracts).toEqual({});
  });

  describe("local deployments (contracts/deployments/31337.json)", () => {
    const dir = mkdtempSync(join(tmpdir(), "certa-config-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const write = (name: string, body: string) => {
      const file = join(dir, name);
      writeFileSync(file, body);
      return file;
    };

    it("points at the repo's contracts/deployments/31337.json by default", () => {
      expect(localDeploymentsFile()).toMatch(/contracts[\\/]deployments[\\/]31337\.json$/);
    });

    it("loads local contract addresses when a local deploy has written them", () => {
      const file = write(
        "31337.json",
        JSON.stringify({
          LockManager: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
          Settlement: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
        }),
      );
      const c = loadConfig(base, { localDeploymentsFile: file });
      expect(c.contracts).toEqual({
        LockManager: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
        Settlement: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
      });
    });

    it("stays empty and valid when the file does not exist", () => {
      const c = loadConfig(base, { localDeploymentsFile: join(dir, "missing.json") });
      expect(c.contracts).toEqual({});
    });

    it("only applies to the local profile", () => {
      const file = write(
        "other.json",
        JSON.stringify({ Hello: "0x5FbDB2315678afecb367f032d93F642f64180aa3" }),
      );
      const c = loadConfig({ ...base, CERTA_ENV: "sandbox" }, { localDeploymentsFile: file });
      expect(c.contracts.Hello).toBe("0x1e27507B4a0CB0C1b39938f7bF2bb244BdFD5ABC");
    });

    it("rejects a malformed file or a bad address", () => {
      const junk = write("junk.json", "not json");
      expect(() => loadConfig(base, { localDeploymentsFile: junk })).toThrow(ConfigError);
      const bad = write("bad.json", JSON.stringify({ LockManager: "0x123" }));
      expect(() => loadConfig(base, { localDeploymentsFile: bad })).toThrow(/contracts/);
    });
  });

  describe("the sandbox deployment (CERTA_DEPLOYMENT=sandbox, Phase 5)", () => {
    it("defaults to the main deployment everywhere", () => {
      expect(loadConfig(base, { localDeploymentsFile: null }).deployment).toBe("main");
      expect(loadConfig({ ...base, CERTA_ENV: "sandbox" }).deployment).toBe("main");
    });

    it("reads contracts/deployments/31337-sandbox.json on the local chain", () => {
      expect(localDeploymentsFile("sandbox")).toMatch(
        /contracts[\\/]deployments[\\/]31337-sandbox\.json$/,
      );
      const c = loadConfig(
        { ...base, CERTA_DEPLOYMENT: "sandbox" },
        { localDeploymentsFile: null },
      );
      expect(c.deployment).toBe("sandbox");
    });

    it("has no addresses on testnet until the sandbox is deployed there", () => {
      const c = loadConfig({ ...base, CERTA_ENV: "sandbox", CERTA_DEPLOYMENT: "sandbox" });
      expect(c.contracts.LockManager).not.toBe("0x617F906e5Cbf1481af3Ac1c295672dB3e5E28FeD");
    });

    it("is refused in production and for unknown names", () => {
      expect(() =>
        loadConfig({
          ...base,
          CERTA_ENV: "production",
          ALLOW_MAINNET: "true",
          CERTA_DEPLOYMENT: "sandbox",
        }),
      ).toThrow(/sandbox/);
      expect(() => loadConfig({ ...base, CERTA_DEPLOYMENT: "test" })).toThrow(ConfigError);
    });
  });

  it("publicConfig leaks no connection strings", () => {
    const pub = JSON.stringify(publicConfig(loadConfig(base, { localDeploymentsFile: null })));
    expect(pub).not.toContain("postgresql://");
    expect(pub).not.toContain("redis://");
  });
});

describe("mockPricesAllowed (decision 2026-12-03: mock prices in the sandbox only)", () => {
  const base = { DATABASE_URL: "postgres://x", REDIS_URL: "redis://x" };
  it("allows local runs", () => {
    expect(mockPricesAllowed(loadConfig({ ...base, CERTA_ENV: "local" }))).toBe(true);
  });
  it("allows the sandbox deployment in the sandbox environment, on Arc testnet", () => {
    const c = loadConfig(
      { ...base, CERTA_ENV: "sandbox", CERTA_DEPLOYMENT: "sandbox" },
      { localDeploymentsFile: null },
    );
    expect(c.chain.id).toBe(5042002);
    expect(mockPricesAllowed(c)).toBe(true);
  });
  it("refuses the main deployment, even in the sandbox environment", () => {
    const c = loadConfig({ ...base, CERTA_ENV: "sandbox" }, { localDeploymentsFile: null });
    expect(mockPricesAllowed(c)).toBe(false);
  });
  it("refuses staging and production", () => {
    const c = loadConfig({ ...base, CERTA_ENV: "staging" }, { localDeploymentsFile: null });
    expect(mockPricesAllowed(c)).toBe(false);
    // Production will not load without ALLOW_MAINNET; check the rule on its own.
    expect(mockPricesAllowed({ ...c, env: "production", deployment: "sandbox" })).toBe(false);
  });
  it("refuses any chain but Arc testnet or the local chain", () => {
    const c = loadConfig(
      { ...base, CERTA_ENV: "sandbox", CERTA_DEPLOYMENT: "sandbox" },
      { localDeploymentsFile: null },
    );
    expect(mockPricesAllowed({ ...c, chain: { ...c.chain, id: 5042 } })).toBe(false);
  });
});

describe("the simulated hedging market (decision 2026-12-04)", () => {
  const base = { DATABASE_URL: "postgres://x", REDIS_URL: "redis://x" };
  const sim = { CERTA_ADAPTER_PRICE_FEED: "sim", CERTA_ADAPTER_FX_VENUE: "sim" };
  it("is allowed locally and in the sandbox deployment on Arc testnet", () => {
    expect(loadConfig({ ...base, ...sim }).adapters.fxVenue).toBe("sim");
    const c = loadConfig(
      { ...base, ...sim, CERTA_ENV: "sandbox", CERTA_DEPLOYMENT: "sandbox" },
      { localDeploymentsFile: null },
    );
    expect(c.adapters.priceFeed).toBe("sim");
  });
  it("is refused on the main deployment and in staging", () => {
    expect(() =>
      loadConfig({ ...base, ...sim, CERTA_ENV: "sandbox" }, { localDeploymentsFile: null }),
    ).toThrow(/sandbox only/);
    expect(() =>
      loadConfig(
        { ...base, ...sim, CERTA_ENV: "staging", CERTA_DEPLOYMENT: "sandbox" },
        { localDeploymentsFile: null },
      ),
    ).toThrow(/sandbox only/);
  });
  it("needs the feed and the venue together, and nothing else", () => {
    expect(() => loadConfig({ ...base, CERTA_ADAPTER_PRICE_FEED: "sim" })).toThrow(/both/);
    expect(() => loadConfig({ ...base, CERTA_ADAPTER_FX_VENUE: "sim" })).toThrow(/both/);
    expect(() => loadConfig({ ...base, ...sim, CERTA_ADAPTER_KYB: "sim" })).toThrow(/only for/);
  });
});

describe("HEDGE_MIN_NOTIONAL_MINOR", () => {
  const base = { DATABASE_URL: "postgres://x", REDIS_URL: "redis://x" };
  it("keeps the approved $5K when unset or empty", () => {
    expect(loadConfig(base).hedging.rebalanceThresholdUsdcMinor).toBe("5000000000");
    expect(
      loadConfig({ ...base, HEDGE_MIN_NOTIONAL_MINOR: "" }).hedging.rebalanceThresholdUsdcMinor,
    ).toBe("5000000000");
  });
  it("lowers the threshold so the sandbox hedges small locks", () => {
    const c = loadConfig({ ...base, HEDGE_MIN_NOTIONAL_MINOR: "100000" });
    expect(c.hedging.rebalanceThresholdUsdcMinor).toBe("100000");
  });
  it("refuses a value that is not whole minor units", () => {
    expect(() => loadConfig({ ...base, HEDGE_MIN_NOTIONAL_MINOR: "0.5" })).toThrow(/whole/);
    expect(() => loadConfig({ ...base, HEDGE_MIN_NOTIONAL_MINOR: "-1" })).toThrow(/whole/);
  });
  it("is refused in production", () => {
    expect(() =>
      loadConfig({
        ...base,
        CERTA_ENV: "production",
        ALLOW_MAINNET: "true",
        HEDGE_MIN_NOTIONAL_MINOR: "1",
      }),
    ).toThrow(/production/);
  });
});
