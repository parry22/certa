import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import type { PrismaClient } from "@certa/db";
import { systemClock } from "@certa/adapters";
import { wireEngine } from "./wiring.js";

const base = { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" };
const noLog = { info: () => {}, error: () => {} };
const db = {} as PrismaClient;

describe("wireEngine: the risk loop's pause key", () => {
  it("refuses to start outside local when contracts exist but no RISK key is set", () => {
    // The sandbox profile is Arc testnet, with the deployed contracts.
    const config = loadConfig({ ...base, CERTA_ENV: "sandbox" });
    expect(config.contracts.RiskManager).toBeDefined();
    const e = wireEngine(config, db, systemClock, {});
    expect(() => e.riskLoop(noLog, async () => [])).toThrow(/RISK_PRIVATE_KEY/);
  });

  it("starts outside local with a RISK key", () => {
    const config = loadConfig({ ...base, CERTA_ENV: "sandbox" });
    const e = wireEngine(config, db, systemClock, {
      // A throwaway key: never funded, never granted anything.
      RISK_PRIVATE_KEY: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
    });
    expect(() => e.riskLoop(noLog, async () => [])).not.toThrow();
  });

  it("falls back to anvil's public key 0 on the local chain only", () => {
    const config = loadConfig(base, { localDeploymentsFile: null });
    const e = wireEngine(config, db, systemClock, {});
    expect(() => e.riskLoop(noLog, async () => [])).not.toThrow();
  });

  it("treats an empty key (KEY= in .env) as unset", () => {
    const local = wireEngine(loadConfig(base, { localDeploymentsFile: null }), db, systemClock, {
      RISK_PRIVATE_KEY: "",
      HEDGE_MARGIN_SOURCE: "",
    });
    expect(() => local.riskLoop(noLog, async () => [])).not.toThrow();
    expect(local.wallet.name).toBe("hedge-wallet");
    const sandbox = wireEngine(loadConfig({ ...base, CERTA_ENV: "sandbox" }), db, systemClock, {
      RISK_PRIVATE_KEY: "",
    });
    expect(() => sandbox.riskLoop(noLog, async () => [])).toThrow(/RISK_PRIVATE_KEY/);
  });
});

describe("wireEngine: the margin source", () => {
  const local = () => loadConfig(base, { localDeploymentsFile: null });

  it("uses the in-memory hedge wallet by default", () => {
    const e = wireEngine(local(), db, systemClock, {});
    expect(e.wallet.name).toBe("hedge-wallet");
    expect(e.vault).toBeNull();
  });

  it("draws from the pool through HedgeVault when asked, with the anvil keys on local", () => {
    const config = local();
    config.contracts.HedgeVault = "0x636c008F47aed46550A4B2183ae33411c423371B";
    const e = wireEngine(config, db, systemClock, { HEDGE_MARGIN_SOURCE: "vault" });
    expect(e.wallet.name).toBe("hedge-vault");
    expect(e.vault).not.toBeNull();
  });

  it("refuses the vault outside local without HEDGER and hedge-wallet keys", () => {
    const config = loadConfig({ ...base, CERTA_ENV: "sandbox" });
    expect(() => wireEngine(config, db, systemClock, { HEDGE_MARGIN_SOURCE: "vault" })).toThrow(
      /HEDGER_PRIVATE_KEY/,
    );
  });

  it("refuses an unknown source", () => {
    expect(() => wireEngine(local(), db, systemClock, { HEDGE_MARGIN_SOURCE: "bank" })).toThrow(
      /must be "mock" or "vault"/,
    );
  });
});

describe("wireEngine: the config-vs-chain check", () => {
  it("is built where contracts are deployed, mock venues or not, and needs no key", () => {
    const e = wireEngine(loadConfig({ ...base, CERTA_ENV: "sandbox" }), db, systemClock, {});
    expect(e.mockVenues).toBe(true);
    expect(e.configCheck(noLog)).not.toBeNull();
  });

  it("is off without deployed contracts", () => {
    const config = loadConfig(base, { localDeploymentsFile: null });
    expect(wireEngine(config, db, systemClock, {}).configCheck(noLog)).toBeNull();
  });
});

describe("wireEngine: reconciliation with mock venues", () => {
  it("is built without the venue check", () => {
    // Anvil's public key 0: the risk loop needs a RISK key where contracts are deployed.
    const RISK_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    const config = loadConfig({ ...base, CERTA_ENV: "sandbox" });
    const e = wireEngine(config, db, systemClock, { RISK_PRIVATE_KEY });
    expect(e.mockVenues).toBe(true);
    const { reconciler } = e.riskLoop(noLog, async () => []);
    expect(reconciler).not.toBeNull();
    // Deps are private; the venue list is what the run iterates for the venue check.
    expect((reconciler as unknown as { d: { venues: unknown[] } }).d.venues).toEqual([]);
  });
});
