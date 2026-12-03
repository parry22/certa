import { describe, expect, it } from "vitest";
import { SimClock } from "@certa/adapters";
import { ConfigChainCheck, configDifferences } from "./config-check.js";
import { CONFIG_DRIFT_RULE } from "./risk-monitor.js";
import { MemoryRiskEventStore } from "./stores.js";
import { CONFIG, FakeChainParams, RecordingActions, USDC } from "./testing.js";

function setup() {
  const clock = new SimClock("2026-03-02T00:00:00.000Z");
  const chain = new FakeChainParams(CONFIG);
  const events = new MemoryRiskEventStore();
  const actions = new RecordingActions();
  const check = () =>
    new ConfigChainCheck({ reader: chain, config: CONFIG, events, alerts: actions, clock });
  return { clock, chain, events, actions, check };
}

describe("config vs chain", () => {
  it("finds no difference when the chain matches the config", () => {
    expect(configDifferences(CONFIG, new FakeChainParams(CONFIG).params)).toEqual([]);
  });

  it("names each field that differs, with the config and chain values", () => {
    const p = new FakeChainParams(CONFIG).params;
    p.limits.maxPerLock = 50_000n * USDC;
    p.limits.maxUtilisationBps = 7000;
    p.withdrawalNoticeSeconds = 3n * 86_400n;
    p.reserveBps = 500;
    p.oracles![0]!.secondaryMaxStaleness = 7200;
    expect(configDifferences(CONFIG, p)).toEqual([
      {
        field: "risk.maxPerLockUsdcMinor",
        source: "RiskManager.limits().maxPerLock",
        config: "100000000000",
        chain: "50000000000",
      },
      {
        field: "risk.maxPoolUtilisationBps",
        source: "RiskManager.limits().maxUtilisationBps",
        config: "6000",
        chain: "7000",
      },
      {
        field: "risk.poolWithdrawNoticeDays",
        source: "CertaPool.withdrawalNotice()",
        config: "7 days (604800 s)",
        chain: "259200 s",
      },
      {
        field: "risk.poolReserveBps",
        source: "LockManager.params().reserveBps",
        config: "1000",
        chain: "500",
      },
      {
        field: "pricing.onchainMaxFeedStalenessSeconds",
        source: "OracleAdapter.pairOracle(USDC/EURC).secondary.maxStaleness",
        config: "3600",
        chain: "7200",
      },
    ]);
  });

  it("raises a soft event per field, never pauses, and resolves it when they match again", async () => {
    const t = setup();
    const c = t.check();
    expect((await c.run()).ok).toBe(true);
    expect(t.events.events).toEqual([]);

    t.chain.params.limits.maxPerCustomer = 1n;
    t.chain.params.withdrawalNoticeSeconds = 0n;
    const s = await c.run();
    expect(s.ok).toBe(false);
    expect(s.differences.map((d) => d.field)).toEqual([
      "risk.maxPerCustomerUsdcMinor",
      "risk.poolWithdrawNoticeDays",
    ]);
    expect(t.events.events.map((e) => [e.rule, e.subject, e.severity, e.status])).toEqual([
      [CONFIG_DRIFT_RULE, "risk.maxPerCustomerUsdcMinor", "soft", "open"],
      [CONFIG_DRIFT_RULE, "risk.poolWithdrawNoticeDays", "soft", "open"],
    ]);
    expect(t.events.events[0]!.details).toEqual({
      field: "risk.maxPerCustomerUsdcMinor",
      source: "RiskManager.limits().maxPerCustomer",
      config: "250000000000",
      chain: "1",
    });
    expect(t.actions.kinds()).toEqual(["alert", "alert"]); // email and Slack, no page
    expect(t.actions.pauseAttempts).toBe(0);

    // Still different an hour later: no second event, no second alert.
    t.clock.advanceMinutes(60);
    await c.run();
    expect(t.events.events).toHaveLength(2);
    expect(t.actions.kinds()).toEqual(["alert", "alert"]);

    // One field fixed: its event resolves; the other stays open.
    t.chain.params.limits.maxPerCustomer = BigInt(CONFIG.risk.maxPerCustomerUsdcMinor);
    await c.run();
    expect(t.events.events.map((e) => e.status)).toEqual(["resolved", "open"]);
    expect(t.actions.kinds()).toEqual(["alert", "alert", "resolved"]);
    expect(t.actions.widened).toBe(false);
    expect(t.actions.pauseAttempts).toBe(0);
  });

  it("adopts open events after a restart instead of opening duplicates", async () => {
    const t = setup();
    t.chain.params.reserveBps = 1;
    await t.check().run();
    const restarted = t.check();
    await restarted.run();
    expect(t.events.events).toHaveLength(1);
    t.chain.params.reserveBps = CONFIG.risk.poolReserveBps;
    await restarted.run();
    expect(t.events.events.map((e) => e.status)).toEqual(["resolved"]);
  });

  it("leaves events as they are when the chain cannot be read, and says so", async () => {
    const t = setup();
    t.chain.params.reserveBps = 1;
    const c = t.check();
    await c.run();
    t.chain.fail = true;
    const s = await c.run();
    expect(s).toMatchObject({ ok: null, error: "chain read failed" });
    expect(t.events.events.map((e) => e.status)).toEqual(["open"]);
    // The health output keeps the last differences it saw.
    expect(c.status().differences.map((d) => d.field)).toEqual(["risk.poolReserveBps"]);
  });

  it("skips the oracle staleness when OracleAdapter is not deployed", () => {
    const p = new FakeChainParams(CONFIG).params;
    p.oracles = null;
    expect(configDifferences(CONFIG, p)).toEqual([]);
  });

  it("reports its state for the health output", async () => {
    const t = setup();
    const c = t.check();
    expect(c.status()).toEqual({ checkedAt: null, ok: null, differences: [], error: null });
    await c.run();
    expect(c.status()).toEqual({
      checkedAt: "2026-03-02T00:00:00.000Z",
      ok: true,
      differences: [],
      error: null,
    });
  });
});
