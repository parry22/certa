/**
 * The hedge demo's scenarios (owner's metric "The hedge visibly works"): a lock is quoted,
 * hedged, carried through an EUR move to maturity and settled, and its net result is compared
 * with the margin its quote priced in. This is the in-memory run: the real quote engine (passed
 * in, so this package does not depend on it), the real hedger, and the simulated market and
 * venue on a simulated clock. No chain, no database: it runs in CI.
 *
 * The same report shape comes from a run against a stack (scripts/hedge-scenarios.ts, mode
 * api), where the API, keeper, hedger and chain do each step and time travel replaces the
 * simulated clock.
 */
import {
  MemoryMarketState,
  SIM_MARKET_LABEL,
  SimClock,
  createAdapters,
  simVenueFundingBps,
  type FxVenue,
  type PriceFeed,
} from "@certa/adapters";
import { loadConfig, type CertaConfig } from "@certa/config";
import { parseMoney } from "@certa/money";
import type { Pair } from "@certa/types";
import {
  attribute,
  markAt,
  plain,
  sliceSize,
  wadOf,
  type AttributedLock,
  type HedgeLeg,
  type LockAttribution,
  type PathPoint,
} from "./attribution.js";
import { MemoryLockSource, type LockSide, type LockView } from "./exposure.js";
import { Hedger } from "./hedger.js";
import { MemoryHedgeStore, type OrderRecord } from "./stores.js";

const PAIR: Pair = "USDC/EURC";

export interface DemoScenario {
  name: string;
  label: string;
  /** move: EUR moves steadily over the lock's life. shock: all at once, early. flat: no move. */
  kind: "move" | "shock" | "flat";
  /** EUR against USD at settlement, bps: +1000 is EUR 10% dearer. */
  eurMoveBps: number;
}

/** The owner's four: EUR +10%, −10%, flat, and a 20% shock. */
export const DEMO_SCENARIOS: readonly DemoScenario[] = [
  { name: "eur_up_10", label: "EUR +10%", kind: "move", eurMoveBps: 1_000 },
  { name: "eur_down_10", label: "EUR −10%", kind: "move", eurMoveBps: -1_000 },
  { name: "flat", label: "EUR flat", kind: "flat", eurMoveBps: 0 },
  { name: "shock_up_20", label: "EUR +20% shock", kind: "shock", eurMoveBps: 2_000 },
];

/** The quote the demo needs, from the quote engine. */
export interface DemoQuote {
  quoteId: string;
  rate: bigint;
  eurcAmount: bigint;
  fee: bigint;
  maturity: Date;
  components: { spot: string; forward: string; hedgeCostBps: string; bufferBps: string };
}

export type QuoteFn = (
  deps: { config: CertaConfig; clock: SimClock; priceFeeds: PriceFeed[]; venue: FxVenue },
  req: { side: LockSide; usdcNotional: bigint; tenorSeconds: number },
) => Promise<DemoQuote>;

export interface ScenarioOutcome {
  name: string;
  label: string;
  kind: DemoScenario["kind"];
  eurMoveBps: number;
  lock: {
    id: string;
    side: LockSide;
    usdcNotional: bigint;
    rate: bigint;
    eurcAmount: bigint;
    fee: bigint;
    tenorSeconds: number;
    quotedSpot: string;
    forward: string;
    bufferBps: string;
    hedgeCostBps: string;
  };
  attribution: LockAttribution;
  path: PathPoint[];
  /** Memory runs: the venue's own account against the attributed hedge result. */
  venueCheck?: { venueResult: bigint; attributed: bigint };
}

export interface DemoReport {
  kind: "certa.hedge-demo";
  version: 1;
  label: string;
  mode: "memory" | "api";
  generatedAt: string;
  market: { eurUsd: string; source: string };
  settings: {
    usdcNotional: string;
    side: LockSide;
    tenorSeconds: number;
    venueFeeBps: string;
    venueFundingBps: number;
    toleranceBpsOfNotional: number;
    api?: string;
  };
  scenarios: ScenarioOutcome[];
  allPass: boolean;
}

export interface MemoryRunOptions {
  quote: QuoteFn;
  /** EUR/USD (18 decimals) the market starts from, and where it came from. */
  eurUsd: bigint;
  source: string;
  usdcNotional: bigint;
  tenorSeconds: number;
  side?: LockSide;
  venue?: { feeBps?: bigint; fundingBps?: number };
  scenarios?: readonly DemoScenario[];
  start?: Date;
  now?: () => Date;
}

/** Points on each path, from the lock to settlement. */
const STEPS = 12;
/** The simulated market's overlays last at most an hour: hold one by setting it again. */
const HOLD_MS = 30 * 60_000;

const legOf = (o: OrderRecord | undefined): HedgeLeg | null =>
  o && o.filled > 0n && o.avgRate !== null
    ? {
        rate: o.avgRate,
        mid: o.reason.mid ? BigInt(o.reason.mid) : null,
        filled: o.filled,
        fee: o.fee,
        at: o.at,
      }
    : null;

/** Settings of the in-memory runs (the local profile with the simulated market). */
export function memoryConfig(): CertaConfig {
  return loadConfig(
    {
      DATABASE_URL: "postgresql://memory",
      REDIS_URL: "redis://memory",
      CERTA_ADAPTER_PRICE_FEED: "sim",
      CERTA_ADAPTER_FX_VENUE: "sim",
      HEDGE_MIN_NOTIONAL_MINOR: "0",
    },
    { localDeploymentsFile: null },
  );
}

async function runOne(o: MemoryRunOptions, s: DemoScenario, i: number): Promise<ScenarioOutcome> {
  const side = o.side ?? "sell_base";
  const config = memoryConfig();
  const clock = new SimClock(o.start ?? "2026-12-04T09:00:00.000Z");
  const adapters = createAdapters(config, {
    clock,
    sim: {
      state: new MemoryMarketState(clock),
      reference: { kind: "fixed", eurUsd: o.eurUsd },
      cacheMs: 0,
      ...(o.venue ? { venue: o.venue } : {}),
    },
  });
  const market = adapters.market!;
  const venue = adapters.fxVenue;
  await venue.addMargin(parseMoney("1000000", "USDC"));
  const locks = new MemoryLockSource();
  const store = new MemoryHedgeStore();
  const hedger = new Hedger({
    venues: [venue],
    locks,
    store,
    clock,
    options: {
      thresholdMinor: BigInt(config.hedging.rebalanceThresholdUsdcMinor),
      maxChildMinor: BigInt(config.hedging.maxChildOrderUsdcMinor),
      slippageCapBps: config.hedging.slippageCapBps,
    },
  });

  const q = await o.quote(
    { config, clock, priceFeeds: adapters.priceFeeds, venue },
    { side, usdcNotional: o.usdcNotional, tenorSeconds: o.tenorSeconds },
  );
  const openedAt = clock.now();
  const view: LockView = {
    key: `memory:${i + 1}`,
    pair: PAIR,
    side,
    status: "active",
    usdcNotional: o.usdcNotional,
    eurcAmount: q.eurcAmount,
    fee: q.fee,
    rate: q.rate,
    openedAt,
    maturity: q.maturity,
    closedAt: null,
  };
  locks.upsert(view);
  const opened = await hedger.rebalance(PAIR);
  const entry = legOf(opened.orders.find((x) => x.filled > 0n));
  const lock: AttributedLock = {
    key: view.key,
    side,
    usdcNotional: o.usdcNotional,
    eurcAmount: q.eurcAmount,
    rate: q.rate,
    fee: q.fee,
    quote: {
      spot: wadOf(q.components.spot),
      forward: wadOf(q.components.forward),
      hedgeCostBps: q.components.hedgeCostBps,
      bufferBps: q.components.bufferBps,
    },
  };

  const lifeMs = q.maturity.getTime() - openedAt.getTime();
  const target = (k: number) =>
    s.kind === "flat"
      ? 0
      : s.kind === "move"
        ? Math.round((s.eurMoveBps * k) / STEPS)
        : k >= 3
          ? s.eurMoveBps
          : 0;
  const hold = async (bps: number) => {
    if (bps === 0) {
      if ((await market.state.overlay()) !== null) await market.clearOverlay("scenario-runner");
      return;
    }
    await market.setOverlay({
      kind: "shock",
      eurMoveBps: bps,
      ttlSeconds: 3_600,
      setBy: "scenario-runner",
    });
  };
  const mid = async () => (await venue.getMid(PAIR)).scaled;
  const path: PathPoint[] = [markAt(lock, entry, await mid(), { t: 0, eurMoveBps: 0 })];
  for (let k = 1; k <= STEPS; k++) {
    const until = openedAt.getTime() + Math.round((lifeMs * k) / STEPS);
    // Carry the market forward in steps under the overlay's one-hour limit.
    while (clock.now().getTime() < until) {
      await hold(target(k - 1));
      clock.advance(Math.min(HOLD_MS, until - clock.now().getTime()));
      await hedger.rebalance(PAIR);
    }
    await hold(target(k));
    if (k < STEPS) {
      const acct = await venue.getAccount();
      path.push(
        markAt(lock, entry, await mid(), {
          t: Math.round((clock.now().getTime() - openedAt.getTime()) / 1000),
          eurMoveBps: target(k),
          funding: acct.totals.fundingMinor,
        }),
      );
    }
  }

  // Maturity: the lock settles and the hedger closes its slice.
  locks.close(view.key, "settled", clock.now());
  const closed = await hedger.rebalance(PAIR);
  const exitOrder = closed.orders.find((x) => x.filled > 0n);
  const exit = legOf(exitOrder);
  const acct = await venue.getAccount();
  const markMid = exit?.mid ?? (await mid());
  const attribution = attribute({ lock, entry, exit, markMid, funding: acct.totals.fundingMinor });
  path.push({
    t: Math.round((clock.now().getTime() - openedAt.getTime()) / 1000),
    eurMoveBps: target(STEPS),
    mid: markMid,
    lockPnl: attribution.lockPnl,
    hedgePnl: attribution.hedgePnl,
    net: attribution.net,
  });
  const venueResult =
    acct.totals.realisedPnlMinor +
    acct.unrealisedPnlMinor +
    acct.totals.feesMinor +
    acct.totals.fundingMinor;
  return {
    name: s.name,
    label: s.label,
    kind: s.kind,
    eurMoveBps: s.eurMoveBps,
    lock: {
      id: q.quoteId,
      side,
      usdcNotional: o.usdcNotional,
      rate: q.rate,
      eurcAmount: q.eurcAmount,
      fee: q.fee,
      tenorSeconds: o.tenorSeconds,
      quotedSpot: q.components.spot,
      forward: q.components.forward,
      bufferBps: q.components.bufferBps,
      hedgeCostBps: q.components.hedgeCostBps,
    },
    attribution,
    path,
    venueCheck: {
      venueResult,
      attributed: attribution.hedgePnl + attribution.venueFees + attribution.funding,
    },
  };
}

/** Run every scenario in memory, each on a fresh market and venue. */
export async function runMemoryScenarios(o: MemoryRunOptions): Promise<DemoReport> {
  const scenarios = o.scenarios ?? DEMO_SCENARIOS;
  const out: ScenarioOutcome[] = [];
  for (const [i, s] of scenarios.entries()) out.push(await runOne(o, s, i));
  return demoReport("memory", out, {
    eurUsd: o.eurUsd,
    source: o.source,
    usdcNotional: o.usdcNotional,
    side: o.side ?? "sell_base",
    tenorSeconds: o.tenorSeconds,
    venueFeeBps: o.venue?.feeBps ?? 2n,
    venueFundingBps: o.venue?.fundingBps ?? simVenueFundingBps(memoryConfig().pricing.model),
    now: o.now ?? (() => new Date()),
  });
}

export function demoReport(
  mode: DemoReport["mode"],
  scenarios: ScenarioOutcome[],
  s: {
    eurUsd: bigint;
    source: string;
    usdcNotional: bigint;
    side: LockSide;
    tenorSeconds: number;
    venueFeeBps: bigint;
    venueFundingBps: number;
    api?: string;
    now: () => Date;
  },
): DemoReport {
  const WAD = 10n ** 18n;
  const eurUsd = `${s.eurUsd / WAD}.${(s.eurUsd % WAD).toString().padStart(18, "0").slice(0, 6)}`;
  return {
    kind: "certa.hedge-demo",
    version: 1,
    label: SIM_MARKET_LABEL,
    mode,
    generatedAt: s.now().toISOString(),
    market: { eurUsd, source: s.source },
    settings: {
      usdcNotional: s.usdcNotional.toString(),
      side: s.side,
      tenorSeconds: s.tenorSeconds,
      venueFeeBps: s.venueFeeBps.toString(),
      venueFundingBps: s.venueFundingBps,
      toleranceBpsOfNotional: 5,
      ...(s.api ? { api: s.api } : {}),
    },
    scenarios,
    allPass: scenarios.length > 0 && scenarios.every((x) => x.attribution.pass === true),
  };
}

/** The report as JSON (bigints as strings), for files and the docs chart. */
export function reportJson(r: DemoReport): string {
  return `${JSON.stringify(plain(r), null, 2)}\n`;
}

/** A lock's hedge report as GET /v1/sandbox/hedge/report shows it (amounts as strings). */
export interface ApiLockHedge {
  lockId: string;
  onchainId: string | null;
  reference: string | null;
  status: string;
  side: LockSide;
  usdcNotional: string;
  eurcAmount: string;
  rate: string;
  quote: { spot: string; forward: string; hedgeCostBps: string; bufferBps: string } | null;
  openedAt: string | null;
  closedAt: string | null;
  entryRate: string | null;
  entryMid: string | null;
  exitRate: string | null;
  markMid: string;
  basis: "settled" | "mark" | "pending";
  fee: string;
  lockPnl: string;
  hedgePnl: string;
  venueFees: string;
  funding: string;
  net: string;
  pricedMargin: { fee: string; spread: string; hedgeCost: string; total: string } | null;
  deviation: string | null;
  deviationBps: number | null;
  tolerance: string;
  pass: boolean | null;
}

const wadOrNull = (s: string | null) => (s === null ? null : wadOf(s));

/** The lock as attribution sees it, from its API report. */
export function apiLock(v: ApiLockHedge): AttributedLock {
  return {
    key: v.onchainId ?? v.lockId,
    side: v.side,
    usdcNotional: BigInt(v.usdcNotional),
    eurcAmount: BigInt(v.eurcAmount),
    rate: wadOf(v.rate),
    fee: BigInt(v.fee),
    quote: v.quote
      ? {
          spot: wadOf(v.quote.spot),
          forward: wadOf(v.quote.forward),
          hedgeCostBps: v.quote.hedgeCostBps,
          bufferBps: v.quote.bufferBps,
        }
      : null,
  };
}

/**
 * The hedge's entry leg for marking a lock along its path (api mode): the report's entry fill,
 * paying the entry fee the report charged the slice while it was open (`venueFees`, basis mark).
 */
export function apiEntryLeg(v: ApiLockHedge): HedgeLeg | null {
  if (v.entryRate === null) return null;
  return {
    rate: wadOf(v.entryRate),
    mid: wadOrNull(v.entryMid),
    filled: sliceSize({ eurcAmount: BigInt(v.eurcAmount) }, wadOf(v.entryRate)),
    fee: -BigInt(v.venueFees),
    at: new Date(v.openedAt ?? 0),
  };
}

/** A scenario's outcome from a run against a stack: the settled report and the sampled path. */
export function apiOutcome(
  s: DemoScenario,
  v: ApiLockHedge,
  path: PathPoint[],
  tenorSeconds: number,
): ScenarioOutcome {
  const lock = apiLock(v);
  const p = v.pricedMargin;
  const t =
    v.openedAt && v.closedAt
      ? Math.round((Date.parse(v.closedAt) - Date.parse(v.openedAt)) / 1000)
      : (path.at(-1)?.t ?? 0);
  const attribution: LockAttribution = {
    lockKey: lock.key,
    side: v.side,
    usdcNotional: lock.usdcNotional,
    rate: lock.rate,
    entryRate: wadOrNull(v.entryRate),
    exitRate: wadOrNull(v.exitRate),
    markMid: wadOf(v.markMid),
    fee: lock.fee,
    lockPnl: BigInt(v.lockPnl),
    hedgePnl: BigInt(v.hedgePnl),
    venueFees: BigInt(v.venueFees),
    funding: BigInt(v.funding),
    net: BigInt(v.net),
    priced: p
      ? {
          fee: BigInt(p.fee),
          spread: BigInt(p.spread),
          hedgeCost: BigInt(p.hedgeCost),
          total: BigInt(p.total),
        }
      : null,
    deviation: v.deviation === null ? null : BigInt(v.deviation),
    deviationBps: v.deviationBps,
    toleranceMinor: BigInt(v.tolerance),
    // Only a settled slice counts: one still marked at the market has not been closed.
    pass: v.basis === "settled" ? v.pass : null,
  };
  return {
    name: s.name,
    label: s.label,
    kind: s.kind,
    eurMoveBps: s.eurMoveBps,
    lock: {
      id: v.lockId,
      side: v.side,
      usdcNotional: lock.usdcNotional,
      rate: lock.rate,
      eurcAmount: lock.eurcAmount,
      fee: lock.fee,
      tenorSeconds,
      quotedSpot: v.quote?.spot ?? "",
      forward: v.quote?.forward ?? "",
      bufferBps: v.quote?.bufferBps ?? "",
      hedgeCostBps: v.quote?.hedgeCostBps ?? "",
    },
    attribution,
    path: [
      ...path,
      {
        t,
        eurMoveBps: s.eurMoveBps,
        mid: attribution.markMid,
        lockPnl: attribution.lockPnl,
        hedgePnl: attribution.hedgePnl,
        net: attribution.net,
      },
    ],
  };
}
