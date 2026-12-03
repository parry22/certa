/**
 * The risk monitor. Every tick it takes a snapshot of the book (exposure, margin, feeds,
 * venues, pool, P&L) and checks it against the rules.
 *
 * Each rule produces conditions keyed rule|subject|severity. A condition becomes a breach once
 * it has held for its duration ("for 2 minutes"), so one bad tick does not pause. A breach
 * opens a risk event once and keeps it open while the condition holds; the event resolves
 * itself when the metric recovers.
 *
 *   soft breach: alert (email + Slack) and widen quote buffers (decision D4)
 *   hard breach: pause new locks on-chain, page on-call, widen buffers
 *
 * The monitor never unpauses: only ADMIN can (decision D8). Buffers go back to normal once no
 * event has been open for the cool-down. Pausing only stops new locks; hedging and settlement
 * carry on (the contracts never let a pause block settlement).
 */
import type { CertaConfig } from "@certa/config";
import type { Pair } from "@certa/types";
import { abs } from "./exposure.js";
import type { HedgeState } from "./hedger.js";
import type { VenueMargin } from "./margin.js";
import type { RiskEventRecord, RiskEventStore, Severity } from "./stores.js";

/** Rule name of events opened by reconciliation (see reconcile.ts). */
export const RECONCILIATION_RULE = "reconciliation";
/** Rule name of events opened by the config-vs-chain check (see config-check.ts). */
export const CONFIG_DRIFT_RULE = "config_drift";

export interface RiskOptions {
  unhedgedSoftMinor: bigint;
  unhedgedSoftForMs: number;
  unhedgedHardMinor: bigint;
  unhedgedHardForMs: number;
  marginSoftBps: bigint;
  marginHardBps: bigint;
  venueDownSoftForMs: number;
  venueDownHardForMs: number;
  poolUtilisationSoftBps: bigint;
  dailyLossSoftBps: bigint;
  dailyLossHardBps: bigint;
  marketMoveSoftBps: bigint;
  marketMoveWindowMs: number;
  bufferCoolDownMs: number;
  unbookedLossSoftMinor: bigint;
  unbookedLossForMs: number;
  /** Indexer lag (blocks) that, held for `indexerLagForMs`, is a soft breach. */
  indexerLagSoftBlocks?: bigint;
  indexerLagForMs?: number;
}

/** Defaults while config has no values: about 5 minutes of Arc blocks, held 2 minutes. */
export const INDEXER_LAG_SOFT_BLOCKS = 600n;
export const INDEXER_LAG_FOR_MS = 120_000;

export function riskOptions(c: CertaConfig["riskMonitor"]): RiskOptions {
  return {
    unhedgedSoftMinor: BigInt(c.unhedgedSoftUsdcMinor),
    unhedgedSoftForMs: c.unhedgedSoftForMs,
    unhedgedHardMinor: BigInt(c.unhedgedHardUsdcMinor),
    unhedgedHardForMs: c.unhedgedHardForMs,
    marginSoftBps: BigInt(c.marginSoftBps),
    marginHardBps: BigInt(c.marginHardBps),
    venueDownSoftForMs: c.venueDownSoftForMs,
    venueDownHardForMs: c.venueDownHardForMs,
    poolUtilisationSoftBps: BigInt(c.poolUtilisationSoftBps),
    dailyLossSoftBps: BigInt(c.dailyLossSoftBps),
    dailyLossHardBps: BigInt(c.dailyLossHardBps),
    marketMoveSoftBps: BigInt(c.marketMoveSoftBps),
    marketMoveWindowMs: c.marketMoveWindowMs,
    bufferCoolDownMs: c.bufferCoolDownMs,
    unbookedLossSoftMinor: BigInt(c.unbookedLossSoftUsdcMinor),
    unbookedLossForMs: c.unbookedLossForMs,
  };
}

export interface FeedStatus {
  source: string;
  /** false: stale (over the age limit), from the future, zero, or the read failed. */
  usable: boolean;
  ageMs: number | null;
  rate: bigint | null;
}

export interface PairFeeds {
  pair: Pair;
  feeds: FeedStatus[];
  /** The usable feeds differ by more than the pricing limit. */
  disagree: boolean;
}

export interface RiskSnapshot {
  at: Date;
  exposures: HedgeState[];
  margins: VenueMargin[];
  feeds: PairFeeds[];
  /** Venue mid per pair, when one was readable. */
  mids: ReadonlyMap<Pair, bigint>;
  /** Null when the chain could not be read. */
  pool: { utilisationBps: bigint; totalAssets: bigint } | null;
  /** The day's P&L so far, USDC minor units. */
  dailyPnl: bigint;
  /** Venues where a margin top-up failed in the last run. */
  failedTopUps: string[];
  /**
   * With margin drawn from the pool (HedgeVault): what the pool has out, and what the venues
   * it funded hold now. Null or absent otherwise, or when either could not be read.
   */
  hedgeVault?: { outstanding: bigint; venueEquity: bigint } | null;
  /**
   * How many blocks the LockManager indexer's cursor is behind the chain head. Null or absent
   * when either could not be read. A stalled mirror hides new locks from the hedger.
   */
  indexerLagBlocks?: bigint | null;
}

/** What the monitor does about a breach. Every call must be safe to repeat. */
export interface RiskActions {
  alert(event: RiskEventRecord, opts: { page: boolean }): Promise<void>;
  /** Raise the risk buffer (k × multiplier) if it is not raised already. */
  widenBuffers(reason: string): Promise<void>;
  /** Put the buffer back if it was raised. */
  restoreBuffers(): Promise<void>;
  /** Pause new locks on-chain if not paused already. */
  pause(reason: string): Promise<void>;
  /** Tell on-call that the event closed. */
  resolved(event: RiskEventRecord): Promise<void>;
}

export interface Condition {
  rule: string;
  subject: string;
  severity: Severity;
  value: string;
  threshold: string;
  /** How long the condition must hold before it is a breach. */
  forMs: number;
  details?: Record<string, unknown>;
}

const key = (c: Pick<Condition, "rule" | "subject" | "severity">) =>
  `${c.rule}|${c.subject}|${c.severity}`;
const usd = (minor: bigint) =>
  `${minor < 0n ? "-" : ""}$${(abs(minor) / 1_000_000n).toLocaleString("en-US")}`;
const pct = (bps: bigint) => `${Number(bps) / 100}%`;

/** Every condition that is true in this snapshot (the "for" duration is applied later). */
export function conditions(
  s: RiskSnapshot,
  o: RiskOptions,
  midHistory: ReadonlyMap<Pair, bigint>,
): Condition[] {
  const out: Condition[] = [];

  for (const e of s.exposures) {
    const u = abs(e.gap);
    const details = {
      net: e.net.toString(),
      target: e.target.toString(),
      position: e.position.toString(),
    };
    if (u > o.unhedgedHardMinor) {
      out.push({
        rule: "unhedged",
        subject: e.pair,
        severity: "hard",
        value: usd(u),
        threshold: `${usd(o.unhedgedHardMinor)} for ${o.unhedgedHardForMs / 1000}s`,
        forMs: o.unhedgedHardForMs,
        details,
      });
    }
    if (u > o.unhedgedSoftMinor) {
      out.push({
        rule: "unhedged",
        subject: e.pair,
        severity: "soft",
        value: usd(u),
        threshold: `${usd(o.unhedgedSoftMinor)} for ${o.unhedgedSoftForMs / 1000}s`,
        forMs: o.unhedgedSoftForMs,
        details,
      });
    }
  }

  for (const m of s.margins) {
    if (!m.reachable) {
      out.push({
        rule: "venue_down",
        subject: m.venue,
        severity: "hard",
        value: "unreachable",
        threshold: `${o.venueDownHardForMs / 1000}s`,
        forMs: o.venueDownHardForMs,
      });
      out.push({
        rule: "venue_down",
        subject: m.venue,
        severity: "soft",
        value: "unreachable",
        threshold: `${o.venueDownSoftForMs / 1000}s`,
        forMs: o.venueDownSoftForMs,
      });
      continue;
    }
    if (m.ratioBps === null) continue;
    const details = { equity: m.equity.toString(), hedgeSize: m.hedgeSize.toString() };
    if (m.ratioBps < o.marginHardBps) {
      out.push({
        rule: "margin",
        subject: m.venue,
        severity: "hard",
        value: pct(m.ratioBps),
        threshold: `under ${pct(o.marginHardBps)}`,
        forMs: 0,
        details,
      });
    }
    if (m.ratioBps < o.marginSoftBps) {
      out.push({
        rule: "margin",
        subject: m.venue,
        severity: "soft",
        value: pct(m.ratioBps),
        threshold: `under ${pct(o.marginSoftBps)}`,
        forMs: 0,
        details,
      });
    }
  }

  for (const venue of s.failedTopUps) {
    out.push({
      rule: "margin_top_up_failed",
      subject: venue,
      severity: "soft",
      value: "failed",
      threshold: "any failure",
      forMs: 0,
    });
  }

  for (const f of s.feeds) {
    const bad = f.feeds.filter((x) => !x.usable).map((x) => x.source);
    const details = { unusable: bad, disagree: f.disagree };
    if (f.feeds.length > 0 && bad.length === f.feeds.length) {
      out.push({
        rule: "feeds",
        subject: f.pair,
        severity: "hard",
        value: "all sources unusable",
        threshold: "any usable source",
        forMs: 0,
        details,
      });
    }
    if (bad.length > 0 || f.disagree) {
      out.push({
        rule: "feeds",
        subject: f.pair,
        severity: "soft",
        value: bad.length > 0 ? `${bad.join(", ")} unusable` : "sources disagree",
        threshold: "all sources fresh and agreeing",
        forMs: 0,
        details,
      });
    }
  }

  if (s.pool) {
    if (s.pool.utilisationBps > o.poolUtilisationSoftBps) {
      out.push({
        rule: "pool_utilisation",
        subject: "pool",
        severity: "soft",
        value: pct(s.pool.utilisationBps),
        threshold: `over ${pct(o.poolUtilisationSoftBps)}`,
        forMs: 0,
      });
    }
    const loss = -s.dailyPnl;
    const hard = (s.pool.totalAssets * o.dailyLossHardBps) / 10_000n;
    const soft = (s.pool.totalAssets * o.dailyLossSoftBps) / 10_000n;
    const details = { dailyPnl: s.dailyPnl.toString(), totalAssets: s.pool.totalAssets.toString() };
    if (s.pool.totalAssets > 0n && loss > hard) {
      out.push({
        rule: "daily_loss",
        subject: "book",
        severity: "hard",
        value: usd(loss),
        threshold: `${pct(o.dailyLossHardBps)} of the pool (${usd(hard)})`,
        forMs: 0,
        details,
      });
    }
    if (s.pool.totalAssets > 0n && loss > soft) {
      out.push({
        rule: "daily_loss",
        subject: "book",
        severity: "soft",
        value: usd(loss),
        threshold: `${pct(o.dailyLossSoftBps)} of the pool (${usd(soft)})`,
        forMs: 0,
        details,
      });
    }
  }

  // Pool money at venues is booked at cost until ADMIN records a realised loss, so a lasting
  // shortfall means the pool's share price is overstated. Soft: ADMIN decides whether the
  // loss is realised (HedgeVault.recordLoss); the monitor never books it.
  if (s.hedgeVault) {
    const short = s.hedgeVault.outstanding - s.hedgeVault.venueEquity;
    if (short > o.unbookedLossSoftMinor) {
      out.push({
        rule: "unbooked_hedge_loss",
        subject: "HedgeVault",
        severity: "soft",
        value: usd(short),
        threshold: `over ${usd(o.unbookedLossSoftMinor)} for ${o.unbookedLossForMs / 60_000} min`,
        forMs: o.unbookedLossForMs,
        details: {
          outstanding: s.hedgeVault.outstanding.toString(),
          venueEquity: s.hedgeVault.venueEquity.toString(),
          action: "If the loss is realised, ADMIN books it with HedgeVault.recordLoss",
        },
      });
    }
  }

  // The hedger, the unhedged rule and reconciliation all read the mirror. If the indexer stops,
  // new locks are never hedged and nothing else notices. Soft: alert and widen buffers.
  if (s.indexerLagBlocks !== undefined && s.indexerLagBlocks !== null) {
    const limit = o.indexerLagSoftBlocks ?? INDEXER_LAG_SOFT_BLOCKS;
    const forMs = o.indexerLagForMs ?? INDEXER_LAG_FOR_MS;
    if (s.indexerLagBlocks > limit) {
      out.push({
        rule: "indexer_lag",
        subject: "LockManager",
        severity: "soft",
        value: `${s.indexerLagBlocks} blocks`,
        threshold: `over ${limit} blocks for ${forMs / 1000}s`,
        forMs,
      });
    }
  }

  for (const [pair, mid] of s.mids) {
    const then = midHistory.get(pair);
    if (then === undefined || then === 0n) continue;
    const moveBps = (abs(mid - then) * 10_000n) / then;
    if (moveBps > o.marketMoveSoftBps) {
      out.push({
        rule: "market_move",
        subject: pair,
        severity: "soft",
        value: pct(moveBps),
        threshold: `${pct(o.marketMoveSoftBps)} in ${o.marketMoveWindowMs / 60_000} min`,
        forMs: 0,
        details: { from: then.toString(), to: mid.toString() },
      });
    }
  }

  return out;
}

interface Tracked {
  since: number;
  eventId: string | null;
  /**
   * A hard event whose pause transaction failed. The pause is tried again every tick until it
   * goes through or the condition clears; without this a failed pause was never retried and
   * new locks stayed open for the whole breach. Not set for events adopted after a restart:
   * ADMIN may have unpaused on purpose, and only ADMIN unpauses (D8).
   */
  pauseReason?: string;
}

export interface TickResult {
  /** Conditions true this tick. */
  conditions: Condition[];
  opened: RiskEventRecord[];
  resolved: string[];
  paused: boolean;
  buffersWidened: boolean;
}

export interface RiskMonitorDeps {
  events: RiskEventStore;
  actions: RiskActions;
  options: RiskOptions;
}

export class RiskMonitor {
  readonly #tracked = new Map<string, Tracked>();
  /** Mid samples per pair, oldest first, for the market-move rule. */
  readonly #mids = new Map<Pair, Array<{ at: number; mid: bigint }>>();
  #widened = false;
  #lastOpenAt: number | null = null;
  #started = false;

  constructor(private readonly d: RiskMonitorDeps) {}

  /** Adopt events left open by an earlier run, so a restart does not open duplicates. */
  async #resume(now: number): Promise<void> {
    // A widening left by an earlier run (say, a restart inside the cool-down) must still be
    // restored. Restoring is a no-op when nothing is widened, so assume it may be.
    this.#widened = true;
    this.#lastOpenAt = now;
    for (const e of await this.d.events.openEvents()) {
      // Reconciliation events are closed by a person after review, and config-vs-chain events
      // by their own check, not by this monitor.
      if (e.rule === RECONCILIATION_RULE || e.rule === CONFIG_DRIFT_RULE) continue;
      this.#tracked.set(key(e), { since: e.openedAt.getTime(), eventId: e.id });
      this.#widened = true;
      this.#lastOpenAt = now;
    }
  }

  async tick(s: RiskSnapshot): Promise<TickResult> {
    const now = s.at.getTime();
    if (!this.#started) {
      this.#started = true;
      await this.#resume(now);
    }
    const windowStart = this.#recordMids(s);
    const conds = conditions(s, this.d.options, windowStart);
    const live = new Map(conds.map((c) => [key(c), c]));
    const opened: RiskEventRecord[] = [];
    const resolved: string[] = [];
    let paused = false;

    // Conditions that stopped: resolve their events.
    for (const [k, t] of [...this.#tracked]) {
      if (live.has(k)) continue;
      this.#tracked.delete(k);
      if (t.eventId !== null) {
        await this.d.events.resolve(t.eventId, s.at);
        resolved.push(t.eventId);
        // The buffer cool-down counts from when the last event clears (D4).
        this.#lastOpenAt = now;
        await this.d.actions.resolved(this.#resolvedView(k, t, s.at));
      }
    }

    // The first pause failure this tick; thrown once every condition has been handled.
    let pauseError: unknown = null;
    const tryPause = async (t: Tracked, reason: string): Promise<void> => {
      try {
        await this.d.actions.pause(reason);
        paused = true;
        delete t.pauseReason;
      } catch (err) {
        t.pauseReason = reason;
        pauseError ??= err;
      }
    };

    // Conditions that hold: start their clock, or open an event once the duration has passed.
    for (const [k, c] of live) {
      let t = this.#tracked.get(k);
      if (t === undefined) {
        t = { since: now, eventId: null };
        this.#tracked.set(k, t);
      }
      if (t.eventId !== null) {
        if (t.pauseReason !== undefined) await tryPause(t, t.pauseReason);
        continue;
      }
      if (now - t.since < c.forMs) continue;
      const hard = c.severity === "hard";
      const action = hard ? "pause, page, widen buffers" : "alert, widen buffers";
      const event = await this.d.events.open({
        rule: c.rule,
        subject: c.subject,
        severity: c.severity,
        value: c.value,
        threshold: c.threshold,
        action,
        openedAt: s.at,
        ...(c.details ? { details: c.details } : {}),
      });
      t.eventId = event.id;
      opened.push(event);
      const reason = `${c.severity} breach: ${c.rule} on ${c.subject} at ${c.value} (limit ${c.threshold})`;
      // Pause first: it is the step that protects the pool. Alerts follow even if it failed.
      if (hard) await tryPause(t, reason);
      await this.d.actions.alert(event, { page: hard });
      await this.d.actions.widenBuffers(reason);
      this.#widened = true;
    }

    const anyOpen = [...this.#tracked.values()].some((t) => t.eventId !== null);
    if (anyOpen) this.#lastOpenAt = now;
    if (
      this.#widened &&
      !anyOpen &&
      this.#lastOpenAt !== null &&
      now - this.#lastOpenAt >= this.d.options.bufferCoolDownMs
    ) {
      await this.d.actions.restoreBuffers();
      this.#widened = false;
      this.#lastOpenAt = null;
    }

    if (pauseError !== null) throw pauseError;
    return { conditions: conds, opened, resolved, paused, buffersWidened: this.#widened };
  }

  #resolvedView(k: string, t: Tracked, at: Date): RiskEventRecord {
    const [rule = "", subject = "", severity = "soft"] = k.split("|");
    return {
      id: t.eventId!,
      rule,
      subject,
      severity: severity as Severity,
      value: "",
      threshold: "",
      action: "resolved",
      status: "resolved",
      openedAt: new Date(t.since),
      resolvedAt: at,
    };
  }

  /** Store this tick's mids and return, per pair, the oldest mid inside the window. */
  #recordMids(s: RiskSnapshot): Map<Pair, bigint> {
    const now = s.at.getTime();
    const from = now - this.d.options.marketMoveWindowMs;
    const out = new Map<Pair, bigint>();
    for (const [pair, mid] of s.mids) {
      const h = this.#mids.get(pair) ?? [];
      while (h.length > 0 && h[0]!.at < from) h.shift();
      if (h.length > 0) out.set(pair, h[0]!.mid);
      h.push({ at: now, mid });
      this.#mids.set(pair, h);
    }
    return out;
  }
}
