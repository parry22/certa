import { WAD, div, formatWad, priceLock } from "@certa/pricing-model";
import type { PAIRS } from "@certa/types";
import { readSpot, toModelParams, type EngineDeps } from "./engine.js";

/** What markToMarket reads: the price feeds (same checks as a quote), the clock and the params. */
export type MarkDeps = Pick<EngineDeps, "config" | "clock" | "priceFeeds" | "params">;

/** An open lock's terms, amounts in minor units. */
export interface MarkableLock {
  pair: (typeof PAIRS)[number];
  side: "sell_base" | "buy_base";
  deliverAmount: bigint;
  receiveAmount: bigint;
  /** The USDC leg: deliverAmount for sell_base, receiveAmount for buy_base. */
  usdcNotional: bigint;
  maturity: Date;
}

export interface Mark {
  /**
   * What the lock costs the customer against today's fair forward, in USDC minor units:
   * positive when the market moved against them, negative when in their favour. Rounded up
   * (toward an earlier warning).
   */
  customerLoss: bigint;
  forward: bigint;
  remainingSeconds: number;
  components: Record<string, string>;
}

/**
 * Mark-to-market of an open lock (Phase 4, the deposit.low webhook): the same fair forward the
 * cancel price uses (spot from both feeds, covered interest parity, no hedge cost, buffer or
 * funding), compared with the locked terms for the same delivery. EURC is converted at F.
 *
 *   sell_base (customer delivers USDC N, receives EURC E): N − E / F
 *   buy_base  (customer delivers EURC D, receives USDC N): D / F − N
 *
 * This is the mirror image of the cancel engine's pool loss, before its floor at 0. It only
 * drives a warning, so it moves no money and signs nothing. At or after maturity the forward
 * is the spot (one second of carry, as the model needs a positive tenor).
 */
export async function markToMarket(d: MarkDeps, lock: MarkableLock): Promise<Mark> {
  if (lock.usdcNotional <= 0n || lock.deliverAmount <= 0n || lock.receiveAmount <= 0n) {
    throw new Error("lock has non-positive amounts; refusing to mark it");
  }
  const nowS = Math.floor(d.clock.now().getTime() / 1000);
  const maturityS = Math.floor(lock.maturity.getTime() / 1000);
  const remainingS = Math.max(0, maturityS - nowS);
  const { version, params } = await d.params.current();
  const { spot } = await readSpot(d, lock.pair);
  const out = priceLock(
    {
      side: lock.side,
      notionalMinor: lock.usdcNotional,
      tenorSeconds: BigInt(Math.max(1, remainingS)),
    },
    // Depth only feeds slippage, which a mark leaves out; the notional keeps the model happy.
    { spot, volatility: 0n, depthMinor: lock.usdcNotional, netExposureMinor: 0n },
    { ...toModelParams(params, 0), fundingPerYear: 0n, bufferK: 0n },
  );
  const f = out.forward;
  const lossTimesF =
    lock.side === "sell_base"
      ? lock.deliverAmount * f - lock.receiveAmount * WAD
      : lock.deliverAmount * WAD - lock.receiveAmount * f;
  // Round up for either sign; bigint division truncates toward zero, which is up for a gain.
  const customerLoss = lossTimesF > 0n ? div(lossTimesF, f, "ceil") : lossTimesF / f;
  return {
    customerLoss,
    forward: f,
    remainingSeconds: remainingS,
    components: {
      spot: formatWad(spot),
      forward: formatWad(f),
      remainingSeconds: String(remainingS),
      customerLoss: customerLoss.toString(),
      paramsVersion: String(version),
    },
  };
}

/** deposit.low fires when the customer's mark-to-market loss reaches this share of the deposit. */
export const DEPOSIT_LOW_FIRE_PERCENT = 80n;
/** …and can fire again only after the loss has fallen below this share. */
export const DEPOSIT_LOW_REARM_PERCENT = 60n;

/**
 * The deposit.low state machine: `armed` is whether the alarm may fire. Fires at 80% or more
 * of the deposit, re-arms below 60%, so a loss hovering near the line sends one webhook, not
 * one per mark. A lock without a deposit never fires.
 */
export function depositAlarm(
  customerLoss: bigint,
  deposit: bigint,
  armed: boolean,
): "fire" | "rearm" | "none" {
  if (deposit <= 0n) return "none";
  if (armed) return customerLoss * 100n >= deposit * DEPOSIT_LOW_FIRE_PERCENT ? "fire" : "none";
  return customerLoss * 100n < deposit * DEPOSIT_LOW_REARM_PERCENT ? "rearm" : "none";
}
