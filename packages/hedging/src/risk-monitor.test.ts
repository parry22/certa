import { describe, expect, it } from "vitest";
import type { HedgeState } from "./hedger.js";
import { CONFIG_DRIFT_RULE, RiskMonitor, riskOptions, type RiskSnapshot } from "./risk-monitor.js";
import { MemoryRiskEventStore } from "./stores.js";
import { CONFIG, MID0, PAIR, RecordingActions, USDC } from "./testing.js";

const T0 = Date.parse("2026-03-02T00:00:00.000Z");
const OPTIONS = riskOptions(CONFIG.riskMonitor);

function exposure(gap: bigint): HedgeState {
  return { pair: PAIR, net: gap, target: -gap, position: -2n * gap, gap, venues: [] };
}

/** A healthy snapshot at T0 + `s` seconds, with overrides. */
function snap(s: number, over: Partial<RiskSnapshot> = {}): RiskSnapshot {
  return {
    at: new Date(T0 + s * 1000),
    exposures: [exposure(0n)],
    margins: [
      {
        venue: "alpha",
        reachable: true,
        hedgeSize: 1_000_000n * USDC,
        equity: 325_000n * USDC,
        ratioBps: 3_250n,
      },
    ],
    feeds: [
      {
        pair: PAIR,
        feeds: [
          { source: "chainlink", usable: true, ageMs: 1_000, rate: MID0 },
          { source: "stablefx", usable: true, ageMs: 1_000, rate: MID0 },
        ],
        disagree: false,
      },
    ],
    mids: new Map([[PAIR, MID0]]),
    pool: { utilisationBps: 1_000n, totalAssets: 10_000_000n * USDC },
    dailyPnl: 0n,
    failedTopUps: [],
    ...over,
  };
}

function setup() {
  const events = new MemoryRiskEventStore();
  const actions = new RecordingActions();
  const monitor = new RiskMonitor({ events, actions, options: OPTIONS });
  /** Tick every 10 s from `from` to `to` seconds with the same overrides. */
  const run = async (from: number, to: number, over: Partial<RiskSnapshot> = {}) => {
    for (let s = from; s <= to; s += 10) await monitor.tick(snap(s, over));
  };
  return { events, actions, monitor, run };
}

describe("risk monitor", () => {
  it("raises nothing on a healthy book", async () => {
    const t = setup();
    await t.run(0, 600);
    expect(t.events.events).toEqual([]);
    expect(t.actions.calls).toEqual([]);
  });

  it("goes soft after $10K unhedged for 30 s, hard after $25K for 2 minutes, then recovers", async () => {
    const t = setup();
    const gap = { exposures: [exposure(30_000n * USDC)] };
    await t.run(0, 20, gap);
    expect(t.events.events).toEqual([]); // 20 s: under the soft duration
    await t.run(30, 30, gap);
    expect(t.events.events.map((e) => `${e.severity} ${e.rule}`)).toEqual(["soft unhedged"]);
    expect(t.actions.kinds()).toEqual(["alert", "widen"]);
    await t.run(40, 110, gap);
    expect(t.actions.paused).toBe(false); // 110 s: under the hard duration
    await t.run(120, 120, gap);
    expect(t.actions.paused).toBe(true);
    expect(t.actions.kinds()).toEqual(["alert", "widen", "pause", "page"]);

    // Recovery resolves both events; the pause stays (only ADMIN unpauses).
    await t.run(130, 130);
    expect(await t.events.openEvents()).toEqual([]);
    expect(t.actions.paused).toBe(true);
    // Buffers come back 15 minutes after the last open event.
    await t.run(140, 120 + 900);
    expect(t.actions.widened).toBe(true);
    await t.run(130 + 900, 130 + 900);
    expect(t.actions.widened).toBe(false);
  });

  it("does not breach on one bad tick", async () => {
    const t = setup();
    await t.run(0, 0, { exposures: [exposure(100_000n * USDC)] });
    await t.run(10, 300);
    expect(t.events.events).toEqual([]);
  });

  it("goes hard at once on margin under 15% and both feeds stale", async () => {
    const t = setup();
    await t.monitor.tick(
      snap(0, {
        margins: [
          {
            venue: "alpha",
            reachable: true,
            hedgeSize: 1_000_000n * USDC,
            equity: 140_000n * USDC,
            ratioBps: 1_400n,
          },
        ],
      }),
    );
    expect(t.events.events.map((e) => `${e.severity} ${e.rule}`)).toEqual([
      "hard margin",
      "soft margin",
    ]);
    const s = setup();
    const stale = snap(0).feeds[0]!.feeds.map((f) => ({ ...f, usable: false, ageMs: 120_000 }));
    await s.monitor.tick(snap(0, { feeds: [{ pair: PAIR, feeds: stale, disagree: false }] }));
    expect(s.events.events.map((e) => `${e.severity} ${e.rule}`)).toEqual([
      "hard feeds",
      "soft feeds",
    ]);
    expect(s.actions.paused).toBe(true);
  });

  it("goes soft on one stale feed and on feeds that disagree", async () => {
    const t = setup();
    const feeds = snap(0).feeds[0]!.feeds;
    await t.monitor.tick(
      snap(0, {
        feeds: [
          { pair: PAIR, feeds: [{ ...feeds[0]!, usable: false }, feeds[1]!], disagree: false },
        ],
      }),
    );
    expect(t.events.events.map((e) => `${e.severity} ${e.rule} ${e.value}`)).toEqual([
      "soft feeds chainlink unusable",
    ]);
    const s = setup();
    await s.monitor.tick(snap(0, { feeds: [{ pair: PAIR, feeds, disagree: true }] }));
    expect(s.events.events[0]!.value).toBe("sources disagree");
    expect(s.actions.paused).toBe(false);
  });

  it("goes soft on a venue down 10 s and hard at 60 s", async () => {
    const t = setup();
    const down = {
      margins: [{ venue: "alpha", reachable: false, hedgeSize: 0n, equity: 0n, ratioBps: null }],
    };
    await t.run(0, 0, down);
    expect(t.events.events).toEqual([]);
    await t.run(10, 10, down);
    expect(t.events.events.map((e) => e.severity)).toEqual(["soft"]);
    await t.run(20, 50, down);
    expect(t.actions.paused).toBe(false);
    await t.run(60, 60, down);
    expect(t.actions.paused).toBe(true);
  });

  it("measures the day's loss against the pool: soft over 0.5%, hard over 1%", async () => {
    const t = setup();
    await t.monitor.tick(snap(0, { dailyPnl: -50_000n * USDC }));
    expect(t.events.events).toEqual([]); // exactly 0.5% of $10M is not over it
    await t.monitor.tick(snap(10, { dailyPnl: -50_001n * USDC }));
    expect(t.events.events.map((e) => e.severity)).toEqual(["soft"]);
    await t.monitor.tick(snap(20, { dailyPnl: -100_001n * USDC }));
    expect(t.actions.paused).toBe(true);
  });

  it("flags pool utilisation over 50%, a failed top-up and a 2% move in 5 minutes as soft", async () => {
    const t = setup();
    await t.monitor.tick(
      snap(0, {
        pool: { utilisationBps: 5_001n, totalAssets: 10_000_000n * USDC },
        failedTopUps: ["alpha"],
      }),
    );
    expect(t.events.events.map((e) => e.rule).sort()).toEqual([
      "margin_top_up_failed",
      "pool_utilisation",
    ]);

    const m = setup();
    await m.run(0, 290);
    await m.monitor.tick(snap(300, { mids: new Map([[PAIR, (MID0 * 10_201n) / 10_000n]]) }));
    expect(m.events.events.map((e) => `${e.severity} ${e.rule}`)).toEqual(["soft market_move"]);
    expect(m.actions.paused).toBe(false);
  });

  it("alerts ADMIN after vault-funded equity sits $1K under the pool's outstanding for 1 hour", async () => {
    const t = setup();
    const short = (gapUsd: bigint) => ({
      hedgeVault: { outstanding: 500_000n * USDC, venueEquity: (500_000n - gapUsd) * USDC },
    });
    await t.run(0, 7_200, short(1_000n)); // exactly $1K is not over it
    expect(t.events.events).toEqual([]);
    await t.run(7_210, 7_210 + 3_590, short(1_001n));
    expect(t.events.events).toEqual([]); // not yet an hour
    await t.monitor.tick(snap(7_210 + 3_600, short(1_001n)));
    expect(t.events.events.map((e) => `${e.severity} ${e.rule} ${e.subject}`)).toEqual([
      "soft unbooked_hedge_loss HedgeVault",
    ]);
    expect(t.events.events[0]!.details).toMatchObject({
      outstanding: (500_000n * USDC).toString(),
      venueEquity: (498_999n * USDC).toString(),
    });
    expect(t.actions.paused).toBe(false);
    // Booked (outstanding falls) or the venue recovers: the event closes itself.
    await t.monitor.tick(snap(7_210 + 3_610));
    expect(await t.events.openEvents()).toEqual([]);
  });

  it("ignores a vault whose venues show a profit, and a snapshot without vault figures", async () => {
    const t = setup();
    await t.run(0, 7_200, {
      hedgeVault: { outstanding: 500_000n * USDC, venueEquity: 600_000n * USDC },
    });
    await t.run(7_210, 14_400, { hedgeVault: null });
    expect(t.events.events).toEqual([]);
  });

  it("picks up events left open by an earlier run instead of opening them again", async () => {
    const t = setup();
    const gap = { exposures: [exposure(30_000n * USDC)] };
    await t.run(0, 30, gap);
    const again = new RiskMonitor({ events: t.events, actions: t.actions, options: OPTIONS });
    await again.tick(snap(40, gap));
    expect(t.events.events).toHaveLength(1);
    await again.tick(snap(50));
    expect(await t.events.openEvents()).toEqual([]);
  });

  it("still alerts when the pause transaction fails, and reports the failure", async () => {
    const t = setup();
    t.actions.pauseFails = true;
    const stale = snap(0).feeds[0]!.feeds.map((f) => ({ ...f, usable: false }));
    await expect(
      t.monitor.tick(snap(0, { feeds: [{ pair: PAIR, feeds: stale, disagree: false }] })),
    ).rejects.toThrow("pause transaction failed");
    expect(t.actions.kinds()).toContain("page");
  });

  it("tries a failed pause again on the next tick until it goes through", async () => {
    const t = setup();
    t.actions.pauseFails = true;
    const stale = snap(0).feeds[0]!.feeds.map((f) => ({ ...f, usable: false }));
    const down = { feeds: [{ pair: PAIR, feeds: stale, disagree: false }] };
    await expect(t.monitor.tick(snap(0, down))).rejects.toThrow("pause transaction failed");
    const opened = t.events.events.length;
    await expect(t.monitor.tick(snap(10, down))).rejects.toThrow("pause transaction failed");
    expect(t.actions.paused).toBe(false);
    t.actions.pauseFails = false;
    const r = await t.monitor.tick(snap(20, down));
    expect(r.paused).toBe(true);
    expect(t.actions.paused).toBe(true);
    // Once through, it is not sent again, and no event is opened twice.
    expect(t.actions.pauseAttempts).toBe(3);
    await t.monitor.tick(snap(30, down));
    expect(t.actions.pauseAttempts).toBe(3);
    expect(t.events.events).toHaveLength(opened);
  });
  it("restores a widening left by an earlier run once the cool-down passes after a restart", async () => {
    const t = setup();
    // The earlier run widened, its event cleared, and the process restarted mid cool-down.
    t.actions.widened = true;
    const again = new RiskMonitor({ events: t.events, actions: t.actions, options: OPTIONS });
    await again.tick(snap(0));
    expect(t.actions.widened).toBe(true);
    await again.tick(snap(OPTIONS.bufferCoolDownMs / 1000));
    expect(t.actions.widened).toBe(false);
    expect(t.actions.kinds()).toEqual(["restore"]);
  });

  it("goes soft when the lock mirror falls behind the chain head", async () => {
    const t = setup();
    const behind = { indexerLagBlocks: 10_000n };
    await t.run(0, 110, behind);
    expect(t.events.events).toEqual([]); // under the 2 minutes
    await t.run(120, 120, behind);
    expect(t.events.events.map((e) => `${e.severity} ${e.rule}`)).toEqual(["soft indexer_lag"]);
    expect(t.actions.paused).toBe(false);
    await t.run(130, 130, { indexerLagBlocks: 2n });
    expect(await t.events.openEvents()).toEqual([]);
  });

  it("leaves config-vs-chain events to their own check after a restart", async () => {
    const t = setup();
    const drift = await t.events.open({
      rule: CONFIG_DRIFT_RULE,
      subject: "risk.poolReserveBps",
      severity: "soft",
      value: "chain 500",
      threshold: "config 1000",
      action: "alert",
      openedAt: new Date(T0),
    });
    await t.run(0, 1_200);
    // Not adopted, so not resolved by a healthy book, and no buffer widening or restoring.
    expect(t.events.events.find((e) => e.id === drift.id)?.status).toBe("open");
    expect(t.actions.calls).toEqual([]);
  });
});
