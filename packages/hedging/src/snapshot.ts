/**
 * Builds the risk monitor's snapshot from the engine's parts. Reads that fail are reported as
 * what they mean for risk (an unreachable venue, an unusable feed, an unknown pool), never
 * swallowed silently and never allowed to stop the tick.
 */
import type { Clock, FxVenue, PriceFeed } from "@certa/adapters";
import type { Pair } from "@certa/types";
import type { HedgeVaultPort } from "./chain.js";
import type { LockSource } from "./exposure.js";
import type { Hedger } from "./hedger.js";
import type { MarginManager, VenueMargin } from "./margin.js";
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

/**
 * The pool's hedge money still out (HedgeVault) against the equity of the venues it funded.
 * Null when either side cannot be read, so the unbooked-loss rule never fires on a guess.
 */
export async function hedgeVaultFigures(
  vault: Pick<HedgeVaultPort, "outstanding">,
  venues: readonly string[],
  margins: readonly VenueMargin[],
): Promise<RiskSnapshot["hedgeVault"]> {
  let venueEquity = 0n;
  for (const name of venues) {
    const m = margins.find((x) => x.venue === name);
    if (!m || !m.reachable) return null;
    venueEquity += m.equity;
  }
  try {
    return { outstanding: await vault.outstanding(), venueEquity };
  } catch {
    return null;
  }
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
  /** Blocks the lock mirror is behind the chain head (null when unknown). */
  indexerLag?: () => Promise<bigint | null>;
  /** Set when margin comes from the pool through HedgeVault: the vault and the venues it funds. */
  hedgeVault?: { vault: Pick<HedgeVaultPort, "outstanding">; venues: readonly string[] };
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
  const hedgeVault = d.hedgeVault
    ? await hedgeVaultFigures(d.hedgeVault.vault, d.hedgeVault.venues, margins)
    : null;
  let indexerLagBlocks: bigint | null = null;
  try {
    indexerLagBlocks = d.indexerLag ? await d.indexerLag() : null;
  } catch {
    // Unknown lag: the rule is skipped this tick (an RPC outage shows up elsewhere).
  }
  return {
    snapshot: {
      at,
      exposures,
      margins,
      feeds,
      mids,
      pool,
      dailyPnl: pnl,
      failedTopUps,
      hedgeVault,
      indexerLagBlocks,
    },
    finishedDay: finished,
  };
}
