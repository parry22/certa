/**
 * Venue router: split an order across venues so the all-in cost is lowest.
 *
 * Each venue reports a mid, a taker fee and the depth it can fill within its slippage cap.
 * The router assumes impact grows linearly to `slippageCapBps` across that depth (the same
 * shape the pricing engine assumes), and hands the order out in equal slices, each to the
 * venue whose next slice is cheapest. Prices are compared against the best mid, so a venue
 * with a worse mid has to make it up in fees or depth.
 */
import type { FxVenue, VenueSide } from "@certa/adapters";

export interface VenueQuote {
  venue: FxVenue;
  /** Mid, quote per base, 18 decimals. */
  mid: bigint;
  feeBps: number;
  /** Depth on the side we trade (base minor units). */
  depth: bigint;
}

export interface Allocation {
  venue: FxVenue;
  size: bigint;
  mid: bigint;
}

/** Cost scale: cost values are in bps × 10^6. */
const SCALE = 1_000_000n;

/** Cost, in bps × SCALE, of filling `slice` more at `q` after `already` was allocated there. */
function sliceCost(
  q: VenueQuote,
  side: VenueSide,
  ref: bigint,
  already: bigint,
  slice: bigint,
  capBps: bigint,
): bigint {
  // Mid versus the reference mid, against us when we buy at a higher or sell at a lower mid.
  const midBps = ((side === "buy" ? q.mid - ref : ref - q.mid) * 10_000n * SCALE) / ref;
  const feeBps = BigInt(q.feeBps) * SCALE;
  // Average impact of the slice: cap × (already + slice/2) / depth.
  const impact = (capBps * SCALE * (2n * already + slice)) / (2n * q.depth);
  return midBps + feeBps + impact;
}

/**
 * Allocate `size` across `quotes`. Returns one allocation per venue used (size > 0), or
 * fewer than `size` in total when the venues lack depth.
 */
export function route(
  quotes: readonly VenueQuote[],
  side: VenueSide,
  size: bigint,
  capBps: number,
  slices = 20n,
): Allocation[] {
  const usable = quotes.filter((q) => q.depth > 0n && q.mid > 0n);
  if (usable.length === 0 || size <= 0n) return [];
  const ref =
    side === "buy"
      ? usable.reduce((m, q) => (q.mid < m ? q.mid : m), usable[0]!.mid)
      : usable.reduce((m, q) => (q.mid > m ? q.mid : m), usable[0]!.mid);
  const used = new Map<VenueQuote, bigint>(usable.map((q) => [q, 0n]));
  const step = size / slices > 0n ? size / slices : size;
  let left = size;
  while (left > 0n) {
    const slice = left < step ? left : step;
    let best: VenueQuote | null = null;
    let bestCost = 0n;
    for (const q of usable) {
      const already = used.get(q)!;
      if (already + slice > q.depth) continue;
      const cost = sliceCost(q, side, ref, already, slice, BigInt(capBps));
      // Ties go to the earlier venue, so the result is deterministic.
      if (best === null || cost < bestCost) {
        best = q;
        bestCost = cost;
      }
    }
    if (best === null) break; // no venue can take another slice
    used.set(best, used.get(best)! + slice);
    left -= slice;
  }
  return usable
    .filter((q) => used.get(q)! > 0n)
    .map((q) => ({ venue: q.venue, size: used.get(q)!, mid: q.mid }));
}

/**
 * Route `size`, filling first on venues where the trade reduces an open position (a buy on a
 * venue that is short, a sell on one that is long), then the rest by cost across all venues.
 * Without this, buys and sells land on different venues and the venues drift into large
 * opposite positions: the net hedge is right but the gross grows, and with it the margin
 * tied up and the funding paid.
 */
export function routeReducingFirst(
  quotes: readonly VenueQuote[],
  side: VenueSide,
  size: bigint,
  capBps: number,
  positions: ReadonlyMap<string, bigint>,
): Allocation[] {
  const reducible = (q: VenueQuote) => {
    const pos = positions.get(q.venue.name) ?? 0n;
    const r = side === "buy" ? -pos : pos;
    return r > 0n ? r : 0n;
  };
  const first = route(
    quotes.map((q) => ({ ...q, depth: q.depth < reducible(q) ? q.depth : reducible(q) })),
    side,
    size,
    capBps,
  );
  const used = new Map(first.map((a) => [a.venue, a.size]));
  const done = first.reduce((a, x) => a + x.size, 0n);
  const second =
    done < size
      ? route(
          quotes.map((q) => ({ ...q, depth: q.depth - (used.get(q.venue) ?? 0n) })),
          side,
          size - done,
          capBps,
        )
      : [];
  const merged = new Map<FxVenue, Allocation>();
  for (const a of [...first, ...second]) {
    const m = merged.get(a.venue);
    merged.set(a.venue, m ? { ...m, size: m.size + a.size } : { ...a });
  }
  return [...merged.values()];
}
