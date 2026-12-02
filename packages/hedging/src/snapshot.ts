/**
 * Builds the risk monitor's snapshot from the engine's parts. Reads that fail are reported as
 * what they mean for risk (an unreachable venue, an unusable feed, an unknown pool), never
 * swallowed silently and never allowed to stop the tick.
 */
import type { Clock, FxVenue, PriceFeed } from "@certa/adapters";
import type { Pair } from "@certa/types";
import type { LockSource } from "./exposure.js";
import type { Hedger } from "./hedger.js";
import type { MarginManager } from "./margin.js";
import type { PnlTracker, VenueTotals } from "./pnl.js";
import type { FeedStatus, PairFeeds, RiskSnapshot } from "./risk-monitor.js";

/** Pool figures from the chain. */
export interface PoolReader {
  utilisationBps(): Promise<bigint>;
  totalAssets(): Promise<bigint>;
}

export interface FeedLimits {
  maxStalenessSeconds: number;
  maxDeviationBps: number;
  /** A price this far in the future is unusable too (same as pricing). */
  maxClockSkewSeconds: number;
}

export async function feedHealth(
  feeds: readonly PriceFeed[],
  pair: Pair,
  now: Date,
  l: FeedLimits,
): Promise<PairFeeds> {
  const statuses: FeedStatus[] = [];
  for (const f of feeds) {
    try {
      const q = await f.getPrice(pair);
      const ageMs = now.getTime() - q.updatedAt.getTime();
      const usable =
        ageMs <= l.maxStalenessSeconds * 1000 &&
        ageMs >= -l.maxClockSkewSeconds * 1000 &&
        q.rate.scaled > 0n;
      statuses.push({ source: f.source, usable, ageMs, rate: q.rate.scaled });
    } catch {
      statuses.push({ source: f.source, usable: false, ageMs: null, rate: null });
    }
  }
  const rates = statuses.filter((s) => s.usable).map((s) => s.rate!);
  let disagree = false;
  if (rates.length >= 2) {
    const lo = rates.reduce((a, b) => (b < a ? b : a));
    const hi = rates.reduce((a, b) => (b > a ? b : a));
    disagree = (hi - lo) * 10_000n > lo * BigInt(l.maxDeviationBps);
  }
  return { pair, feeds: statuses, disagree };
}

/** First venue mid that can be read, per pair. */
export async function venueMids(
  venues: readonly FxVenue[],
  pairs: readonly Pair[],
): Promise<Map<Pair, bigint>> {
  const out = new Map<Pair, bigint>();
  for (const pair of pairs) {
    for (const v of venues) {
      try {
        out.set(pair, (await v.getMid(pair)).scaled);
        break;
      } catch {
        // try the next venue
      }
    }
  }
  return out;
}

export interface SnapshotDeps {
  clock: Clock;
  pairs: readonly Pair[];
  hedger: Hedger;
  margin: MarginManager;
  venues: readonly FxVenue[];
  feeds: readonly PriceFeed[];
  feedLimits: FeedLimits;
  pool: PoolReader;
  locks: LockSource;
  pnl: PnlTracker;
}

export interface CollectResult {
  snapshot: RiskSnapshot;
  /** Set when the UTC day rolled over: the finished day's venue totals, for the ledger. */
  finishedDay: { day: string; venues: VenueTotals } | null;
}

export async function collectSnapshot(
  d: SnapshotDeps,
  failedTopUps: string[] = [],
): Promise<CollectResult> {
  const at = d.clock.now();
  const exposures = [];
  for (const pair of d.pairs) exposures.push(await d.hedger.state(pair));
  const margins = await d.margin.levels();
  const feeds: PairFeeds[] = [];
  for (const pair of d.pairs) feeds.push(await feedHealth(d.feeds, pair, at, d.feedLimits));
  const mids = await venueMids(d.venues, d.pairs);
  let pool: RiskSnapshot["pool"] = null;
  try {
    const [utilisationBps, totalAssets] = await Promise.all([
      d.pool.utilisationBps(),
      d.pool.totalAssets(),
    ]);
    pool = { utilisationBps, totalAssets };
  } catch {
    // Unknown pool: the loss and utilisation rules are skipped this tick.
  }
  const { pnl, finished } = await d.pnl.update(at, await d.locks.active(), mids);
  return {
    snapshot: { at, exposures, margins, feeds, mids, pool, dailyPnl: pnl, failedTopUps },
    finishedDay: finished,
  };
}
