import { describe, expect, it } from "vitest";
import { loadConfig, type CertaConfig } from "@certa/config";
import type { Adapters } from "@certa/adapters";
import type { PrismaClient } from "@certa/db";
import type { Redis } from "ioredis";
import { checkFaucetFloors, faucetAmountsFromEnv, faucetFloorsFromEnv } from "./sandbox.js";
import { encodeAbiParameters, encodeEventTopics, type Address, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { LOCK_MANAGER_EVENTS } from "@certa/hedging";
import {
  faucetAlertsFromEnv,
  lockCreatedLog,
  quotingFromEnv,
  sandboxChainFromConfig,
} from "./wiring.js";

// Decision 2026-12-03: quotes may be signed on mock prices only in local runs and in the sandbox
// deployment on Arc testnet. The check runs before the database or Redis is used.
const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const KEY_ADDRESS = privateKeyToAddress(KEY);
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

describe("faucet low-balance alerts", () => {
  const wallet = "0x3Ed3613483bb2e45A7E7a4Ccae4A366ab508Ba9c";
  const grant = { usdc: 5_000_000n, eurc: 15_000_000n };

  it("floor at 20 USDC and 10 EURC by default; 0 turns one off; anything else is refused", () => {
    expect(faucetFloorsFromEnv({})).toEqual({ usdc: 20_000_000n, eurc: 10_000_000n });
    expect(
      faucetFloorsFromEnv({
        SANDBOX_FAUCET_LOW_USDC_MINOR: "0",
        SANDBOX_FAUCET_LOW_EURC_MINOR: "",
      }),
    ).toEqual({ usdc: 0n, eurc: 10_000_000n });
    expect(() => faucetFloorsFromEnv({ SANDBOX_FAUCET_LOW_EURC_MINOR: "-1" })).toThrow(/whole/);
    expect(() => faucetFloorsFromEnv({ SANDBOX_FAUCET_LOW_USDC_MINOR: "20 USDC" })).toThrow(
      /whole/,
    );
  });

  it("go out through the risk alerts' channels, once per asset per 6 hours (Redis SET NX PX)", async () => {
    const keys = new Map<string, number>();
    const fakeRedis = {
      async set(key: string, _value: string, _px: "PX", ms: number, _nx: "NX") {
        if (keys.has(key)) return null;
        keys.set(key, ms);
        return "OK";
      },
    } as unknown as Redis;
    const mails: Array<{ to: string; subject: string; text: string }> = [];
    const alerts = faucetAlertsFromEnv(
      { ...base, env: "sandbox" },
      { send: async (m) => (mails.push(m), { id: String(mails.length) }) },
      fakeRedis,
      () => {},
      { ALERT_EMAIL_TO: "ops@example.com", SANDBOX_FAUCET_LOW_USDC_MINOR: "10000000" },
    );
    expect(alerts.floors).toEqual({ usdc: 10_000_000n, eurc: 10_000_000n });
    const log = { error: () => {} };
    await checkFaucetFloors(alerts, { usdc: 9_500_000n, eurc: 50_000_000n }, grant, wallet, log);
    await checkFaucetFloors(alerts, { usdc: 1n, eurc: 50_000_000n }, grant, wallet, log);
    // Above the floor but short of one EURC grant: alerted too.
    await checkFaucetFloors(alerts, { usdc: 50_000_000n, eurc: 12_000_000n }, grant, wallet, log);
    expect([...keys]).toEqual([
      [`certa:alert:faucet-low:${wallet}:USDC`, 6 * 3_600_000],
      [`certa:alert:faucet-low:${wallet}:EURC`, 6 * 3_600_000],
    ]);
    expect(mails).toEqual([
      {
        to: "ops@example.com",
        subject: "[sandbox] Sandbox faucet low on test USDC",
        text: expect.stringContaining(`${wallet} holds 9.5 test USDC, below its floor of 10.`),
      },
      {
        to: "ops@example.com",
        subject: "[sandbox] Sandbox faucet low on test EURC",
        text: expect.stringContaining("holds 12 test EURC, less than one grant of 15."),
      },
    ]);
  });

  it("never fail the request: a gate that cannot reach Redis is logged", async () => {
    const errors: string[] = [];
    await expect(
      checkFaucetFloors(
        {
          floors: { usdc: 20_000_000n, eurc: 0n },
          gate: { take: () => Promise.reject(new Error("ECONNREFUSED")) },
          send: () => Promise.reject(new Error("unreachable")),
        },
        { usdc: 0n, eurc: 0n },
        grant,
        wallet,
        { error: (_o, msg) => errors.push(msg) },
      ),
    ).resolves.toBeUndefined();
    // EURC's floor is 0 (off): only USDC tried, and its failure logged.
    expect(errors).toEqual(["faucet low-balance alert failed"]);
  });
});

describe("lockCreatedLog (the managed lock's fast path)", () => {
  const LM = "0x00000000000000000000000000000000000000AA" as Address;
  const lock = {
    customer: KEY_ADDRESS,
    receiver: KEY_ADDRESS,
    pairId: `0x${"11".repeat(32)}` as Hex,
    side: 0,
    status: 1,
    createdAt: 1n,
    maturity: 2n,
    deliverToken: KEY_ADDRESS,
    receiveToken: KEY_ADDRESS,
    deliverAmount: 1n,
    receiveAmount: 1n,
    rate: 1n,
    usdcNotional: 1n,
    deposit: 1n,
    reserve: 1n,
    partnerId: `0x${"00".repeat(32)}` as Hex,
  };
  const created = (lockId: bigint, quoteNonce: bigint, address: Address = LM) => ({
    address,
    topics: encodeEventTopics({
      abi: LOCK_MANAGER_EVENTS,
      eventName: "LockCreated",
      args: { lockId, customer: KEY_ADDRESS, pairId: lock.pairId },
    }) as Hex[],
    data: encodeAbiParameters(
      [
        LOCK_MANAGER_EVENTS.find((e) => e.type === "event" && e.name === "LockCreated")!
          .inputs[3] as never,
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      [lock, 0n, 0n, quoteNonce] as never,
    ),
  });

  it("finds LockManager's id for the quote's nonce, from LockManager only", () => {
    const other = { address: LM, topics: [`0x${"ab".repeat(32)}` as Hex], data: "0x" as Hex };
    expect(lockCreatedLog([other, created(7n, 99n)], LM, 99n)).toBe(7n);
    expect(lockCreatedLog([created(7n, 99n)], LM, 98n)).toBeNull();
    const elsewhere = "0x00000000000000000000000000000000000000BB" as Address;
    expect(lockCreatedLog([created(7n, 99n, elsewhere)], LM, 99n)).toBeNull();
    expect(lockCreatedLog([], LM, 99n)).toBeNull();
  });
});
