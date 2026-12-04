/**
 * The hedger: keep each pair's venue position holding the EURC the pool owes net (the leg
 * that carries the FX risk; decision 2026-12-04), trading only when the gap, in USDC, is above
 * the threshold. `target` is the USDC position that does it: about −(net exposure), less the
 * locks' spread to the mid. Orders are immediate-or-cancel limits at mid ± the slippage cap,
 * split into child orders and routed across venues, reducing open venue positions first. A partial fill leaves a gap that the
 * next run (the next lock event or the 10-second sweep) picks up.
 */
import { randomUUID } from "node:crypto";
import type { Clock, FxVenue, VenueSide } from "@certa/adapters";
import { divRound, money } from "@certa/money";
import type { Pair } from "@certa/types";
import { abs, eurcExposure, netExposure, targetHedge, type LockSource } from "./exposure.js";
import { routeReducingFirst, type VenueQuote } from "./router.js";
import type { HedgeStore, OrderRecord } from "./stores.js";

export interface HedgerOptions {
  thresholdMinor: bigint;
  maxChildMinor: bigint;
  slippageCapBps: number;
}

export interface VenuePositionView {
  venue: string;
  sizeMinor: bigint;
  /** false: the venue did not answer; size is what our own fills say. */
  reachable: boolean;
}

export interface HedgeState {
  pair: Pair;
  net: bigint;
  target: bigint;
  position: bigint;
  /** target − position: what still has to be bought (positive) or sold (negative). */
  gap: bigint;
  venues: VenuePositionView[];
}

export interface RebalanceResult extends HedgeState {
  orders: OrderRecord[];
  /** Why nothing was traded, when nothing was. */
  skipped?: "within_threshold" | "busy" | "no_venue";
}

export interface HedgerDeps {
  venues: readonly FxVenue[];
  locks: LockSource;
  store: HedgeStore;
  clock: Clock;
  options: HedgerOptions;
}

const WAD = 10n ** 18n;

/**
 * The USDC to trade (positive: buy) to change the EURC the hedge holds by `eurcGap` (positive:
 * hold more EURC long). Closing part of a position moves its EURC at the position's own entry
 * (`|held| / |position|` per USDC); opening moves it at the mid.
 */
export function usdcGap(eurcGap: bigint, position: bigint, held: bigint, mid: bigint): bigint {
  if (eurcGap === 0n) return 0n;
  const want = abs(eurcGap);
  // Selling USDC adds EURC: it closes a long-USDC position, buying closes a short one.
  const sell = eurcGap > 0n;
  const closing = position !== 0n && sell === position > 0n;
  let usdc: bigint;
  if (closing && held !== 0n) {
    const closable = abs(held);
    usdc =
      want <= closable
        ? (abs(position) * want) / closable
        : abs(position) + ((want - closable) * WAD) / mid;
  } else {
    usdc = (want * WAD) / mid;
  }
  return sell ? -usdc : usdc;
}

export class Hedger {
  readonly #busy = new Set<Pair>();
  constructor(private readonly d: HedgerDeps) {}

  /** Exposure, target and the position across venues, without trading. */
  async state(pair: Pair): Promise<HedgeState> {
    const active = await this.d.locks.active(pair);
    const net = netExposure(active, pair);
    const eurcNet = eurcExposure(active, pair);
    const venues: VenuePositionView[] = [];
    // The EURC the open positions hold (long positive): −size × entry at each venue.
    let eurcHeld = 0n;
    let unpriced = 0n;
    for (const v of this.d.venues) {
      try {
        const p = await v.getPosition(pair);
        venues.push({ venue: v.name, sizeMinor: p.sizeMinor, reachable: true });
        if (p.entryRate) eurcHeld -= (p.sizeMinor * p.entryRate.scaled) / WAD;
        else unpriced += p.sizeMinor;
      } catch {
        const sizeMinor = await this.d.store.recordedPosition(v.name, pair);
        venues.push({ venue: v.name, sizeMinor, reachable: false });
        unpriced += sizeMinor;
      }
    }
    const position = venues.reduce((a, v) => a + v.sizeMinor, 0n);
    const mid = await this.#mid(pair);
    if (mid === null) {
      // No venue prices the pair: size on the USDC legs (nothing trades without a quote anyway).
      const target = targetHedge(net);
      return { pair, net, target, position, gap: target - position, venues };
    }
    // A position without an entry rate (a venue that did not answer) counts at the mid.
    eurcHeld -= (unpriced * mid) / WAD;
    const gap = usdcGap(eurcNet - eurcHeld, position, eurcHeld, mid);
    return { pair, net, target: position + gap, position, gap, venues };
  }

  /** The first venue's mid, or null when none answers. */
  async #mid(pair: Pair): Promise<bigint | null> {
    for (const v of this.d.venues) {
      try {
        return (await v.getMid(pair)).scaled;
      } catch {
        // try the next venue
      }
    }
    return null;
  }

  /** Close the gap on `pair` if it is above the threshold. One run per pair at a time. */
  async rebalance(pair: Pair): Promise<RebalanceResult> {
    if (this.#busy.has(pair)) return { ...(await this.state(pair)), orders: [], skipped: "busy" };
    this.#busy.add(pair);
    try {
      return await this.#rebalance(pair);
    } finally {
      this.#busy.delete(pair);
    }
  }

  async #rebalance(pair: Pair): Promise<RebalanceResult> {
    const state = await this.state(pair);
    if (abs(state.gap) <= this.d.options.thresholdMinor) {
      return { ...state, orders: [], skipped: "within_threshold" };
    }
    const side: VenueSide = state.gap > 0n ? "buy" : "sell";
    const reachable = this.d.venues.filter(
      (v) => state.venues.find((s) => s.venue === v.name)?.reachable,
    );
    const orders: OrderRecord[] = [];
    const positions = new Map(state.venues.map((v) => [v.venue, v.sizeMinor]));
    let left = abs(state.gap);
    while (left > 0n) {
      const child = left < this.d.options.maxChildMinor ? left : this.d.options.maxChildMinor;
      const quotes = await this.#quotes(reachable, pair, side);
      const plan = routeReducingFirst(
        quotes,
        side,
        child,
        this.d.options.slippageCapBps,
        positions,
      );
      if (plan.length === 0) break;
      let filled = 0n;
      for (const a of plan) {
        const order = await this.#place(a.venue, pair, side, a.size, a.mid, state);
        orders.push(order);
        filled += order.filled;
        const signed = side === "buy" ? order.filled : -order.filled;
        positions.set(a.venue.name, (positions.get(a.venue.name) ?? 0n) + signed);
      }
      left -= child;
      // Stop when the book is not filling: the next run retries with fresh prices.
      if (filled < child) break;
    }
    if (orders.length === 0) return { ...state, orders, skipped: "no_venue" };
    return { ...state, orders };
  }

  async #quotes(venues: readonly FxVenue[], pair: Pair, side: VenueSide): Promise<VenueQuote[]> {
    const out: VenueQuote[] = [];
    for (const venue of venues) {
      try {
        const [mid, feeBps, depth] = await Promise.all([
          venue.getMid(pair),
          venue.getFeeBps(),
          venue.getDepth(pair),
        ]);
        out.push({
          venue,
          mid: mid.scaled,
          feeBps,
          depth: (side === "buy" ? depth.ask : depth.bid).minor,
        });
      } catch {
        // An unreachable venue is left out of this route; the risk monitor reports it.
      }
    }
    return out;
  }

  async #place(
    venue: FxVenue,
    pair: Pair,
    side: VenueSide,
    size: bigint,
    mid: bigint,
    state: HedgeState,
  ): Promise<OrderRecord> {
    const cap = BigInt(this.d.options.slippageCapBps);
    const limit =
      side === "buy"
        ? divRound(mid * (10_000n + cap), 10_000n, "floor")
        : divRound(mid * (10_000n - cap), 10_000n, "ceil");
    const reason = {
      net: state.net.toString(),
      target: state.target.toString(),
      position: state.position.toString(),
      gap: state.gap.toString(),
      // The venue's mid when the order went out: per-lock attribution marks locks at it.
      mid: mid.toString(),
    };
    const at = this.d.clock.now();
    let record: OrderRecord;
    try {
      const o = await venue.placeOrder({
        pair,
        side,
        size: money(size, "USDC"),
        limitRate: { scaled: limit, base: "USDC", quote: "EURC" },
      });
      record = {
        id: randomUUID(),
        venue: venue.name,
        venueOrderId: o.id,
        pair,
        side,
        size,
        limitRate: limit,
        filled: o.filled.minor,
        avgRate: o.fillRate?.scaled ?? null,
        fee: o.fee.minor,
        status: o.status,
        reason,
        at,
      };
    } catch (err) {
      record = {
        id: randomUUID(),
        venue: venue.name,
        venueOrderId: null,
        pair,
        side,
        size,
        limitRate: limit,
        filled: 0n,
        avgRate: null,
        fee: 0n,
        status: "failed",
        reason: { ...reason, error: err instanceof Error ? err.message : String(err) },
        at,
      };
    }
    await this.d.store.saveOrder(record);
    return record;
  }

  /** Record each venue's position and account, and any new funding payments. */
  async snapshot(pairs: readonly Pair[], since: Date): Promise<void> {
    const takenAt = this.d.clock.now();
    for (const v of this.d.venues) {
      try {
        const acct = await v.getAccount();
        const equity = acct.margin.minor + acct.unrealisedPnlMinor;
        for (const pair of pairs) {
          const pos = await v.getPosition(pair);
          await this.d.store.savePosition({
            venue: v.name,
            pair,
            sizeMinor: pos.sizeMinor,
            entryRate: pos.entryRate?.scaled ?? null,
            margin: acct.margin.minor,
            equity,
            fundingPaid: acct.totals.fundingMinor,
            takenAt,
          });
        }
        const payments = await v.getFundingPayments(since);
        await this.d.store.saveFunding(
          payments.map((p) => ({
            venue: v.name,
            pair: p.pair,
            amount: p.amountMinor,
            paidAt: p.at,
          })),
        );
      } catch {
        // Unreachable: no snapshot this time; the risk monitor reports the outage.
      }
    }
  }
}
