/**
 * Sandbox scenarios (Phase 5, decision X8). A "rate move" shifts the market an organisation's
 * open locks are marked against: their cancellation price and the deposit.low alarm. It never
 * reaches new quotes, as LockManager refuses a rate far from its on-chain oracle.
 */
import type { PriceFeed } from "@certa/adapters";

const BPS = 10_000n;

/** The same feeds with every rate moved by `bps` (positive: more quote per base). */
export function shiftedFeeds(feeds: PriceFeed[], bps: number): PriceFeed[] {
  if (bps === 0) return feeds;
  const factor = BPS + BigInt(bps);
  return feeds.map((f) => ({
    source: f.source,
    async getPrice(pair) {
      const p = await f.getPrice(pair);
      return { ...p, rate: { ...p.rate, scaled: (p.rate.scaled * factor) / BPS } };
    },
  }));
}
