import { randomBytes } from "node:crypto";
import type { Address, Hex } from "viem";
import { PricingError, WAD, div, formatWad, priceLock } from "@certa/pricing-model";
import type { PAIRS } from "@certa/types";
import { Refusal, readSpot, toModelParams, type EngineDeps } from "./engine.js";
import type { CancelQuoteSigner } from "./signer.js";
import type { CancelQuoteMessage } from "./typed-data.js";

/** A signed CancelQuote is valid this long (decision P6). */
export const CANCEL_QUOTE_TTL_SECONDS = 30;

/**
 * What priceCancel needs: the quote engine's dependencies, with a signer that also signs
 * CancelQuotes (`createSigner` returns one). Only config, clock, priceFeeds, venue, params
 * and signer are read.
 */
export type CancelDeps = EngineDeps & { signer: CancelQuoteSigner };

/** The lock as recorded from the chain (the `lock` table), amounts in minor units. */
export interface CancellableLock {
  /** LockManager's lock id. */
  onchainId: bigint;
  pair: (typeof PAIRS)[number];
  side: "sell_base" | "buy_base";
  deliverAmount: bigint;
  receiveAmount: bigint;
  /** The USDC leg: deliverAmount for sell_base, receiveAmount for buy_base. */
  usdcNotional: bigint;
  /** USDC held in escrow for this lock. */
  deposit: bigint;
  maturity: Date;
  /** active | settled | cancelled | defaulted (only "active" can be cancelled). */
  status: string;
}

export interface CancelPrice {
  lockId: bigint;
  /** Total cost in USDC minor units: poolLoss + unwindCost. Never negative. */
  cost: bigint;
  /** The pool's loss on unwinding at today's forward, floored at 0, rounded up. */
  poolLoss: bigint;
  /** The hedge cost of the unwind (venue fee + slippage on the notional), rounded up. */
  unwindCost: bigint;
  /** What LockManager.cancelLock takes from the deposit: min(cost, deposit). */
  fromDeposit: bigint;
  /** What it pulls from the customer's wallet: cost − deposit when the cost is larger, else 0. */
  fromCustomer: bigint;
  /** What goes back to the customer from the deposit: deposit − fromDeposit. */
  refund: bigint;
  expiry: Date;
  nonce: bigint;
  /** The exact EIP-712 message signed, as LockManager.cancelLock takes it. */
  message: CancelQuoteMessage;
  digest: Hex;
  signature: Hex;
  signer: Address;
  paramsVersion: number;
  /** Every input and intermediate, as strings, for the audit trail. */
  components: Record<string, string>;
}

/**
 * Early-cancellation price (decision P6), signed by PRICER for LockManager.cancelLock.
 *
 *   F          = today's fair forward to the lock's maturity: spot from the two feeds (same
 *                freshness and agreement checks as a quote), same reference rates and
 *                covered-interest-parity maths as a quote (`priceLock`), no hedge cost or buffer
 *   poolLoss   = how much better the locked terms are for the customer than F for the same
 *                delivery, in USDC minor units (EURC converted at F), floored at 0:
 *                  sell_base (customer delivers USDC N, receives EURC E): E / F − N
 *                  buy_base  (customer delivers EURC D, receives USDC N): N − D / F
 *   unwindCost = notional × (venue fee + slippage(notional / depth)), as priceLock prices them
 *   cost       = poolLoss + unwindCost
 *
 * Each part is rounded up to a whole USDC minor unit (against the customer, by at most one
 * unit each). Exact bigint maths throughout.
 *
 * Deliberately not included (each would raise the price; adding one is a fee decision):
 * - No WeaveOS fee: the lock's fee was paid up front and is kept (audit assumption 8); P6
 *   names only the loss and the unwind's hedge cost.
 * - No risk buffer: the buffer pays for carrying market risk to maturity; cancelling ends
 *   that risk, and the unwind is priced at today's forward.
 * - No funding: funding is a cost of holding the hedge over time; unwinding stops it.
 * - No discounting: the loss arises at maturity but is charged now, undiscounted, which
 *   slightly overstates it (by about r_USD × time left), in the pool's favour.
 */
export async function priceCancel(d: CancelDeps, lock: CancellableLock): Promise<CancelPrice> {
  if (lock.status !== "active") {
    throw new Refusal(
      "WRONG_STATE",
      `This lock is ${lock.status}, not active, so it cannot be cancelled.`,
      409,
      { status: lock.status },
    );
  }
  const nowMs = d.clock.now().getTime();
  const nowS = Math.floor(nowMs / 1000);
  const maturityS = Math.floor(lock.maturity.getTime() / 1000);
  // LockManager.cancelLock reverts LockMatured once block.timestamp >= maturity.
  if (nowS >= maturityS) {
    throw new Refusal(
      "WRONG_STATE",
      "This lock has reached maturity, so it can no longer be cancelled. It settles instead.",
      409,
      { maturity: maturityS },
    );
  }
  const usdcLeg = lock.side === "sell_base" ? lock.deliverAmount : lock.receiveAmount;
  if (
    lock.usdcNotional <= 0n ||
    usdcLeg !== lock.usdcNotional ||
    lock.deliverAmount <= 0n ||
    lock.receiveAmount <= 0n ||
    lock.deposit < 0n ||
    lock.onchainId < 0n
  ) {
    // Our own record is inconsistent: an internal error, not the caller's.
    throw new Error(`lock ${lock.onchainId} has inconsistent amounts; refusing to price a cancel`);
  }

  const { version, params } = await d.params.current();
  const { spot, sources } = await readSpot(d, lock.pair);
  const depth = await d.venue.getDepth(lock.pair);
  const depthMinor = depth.bid.minor < depth.ask.minor ? depth.bid.minor : depth.ask.minor;
  const remainingS = maturityS - nowS;

  // The quote model at today's inputs for the time left. Only its forward, venue fee and
  // slippage are used, so funding, buffer and fee are zeroed (see above).
  let out;
  try {
    out = priceLock(
      { side: lock.side, notionalMinor: lock.usdcNotional, tenorSeconds: BigInt(remainingS) },
      { spot, volatility: 0n, depthMinor, netExposureMinor: 0n },
      { ...toModelParams(params, 0), fundingPerYear: 0n, bufferK: 0n },
    );
  } catch (e) {
    if (e instanceof PricingError && e.code === "INSUFFICIENT_LIQUIDITY") {
      throw new Refusal(
        "INSUFFICIENT_LIQUIDITY",
        "The hedge venue cannot absorb this lock's unwind right now, so no cancellation price can be given. Try again later.",
        503,
      );
    }
    throw e;
  }
  const f = out.forward;

  // The pool's loss at maturity, scaled by F (so the division happens once, rounded up):
  // positive when the locked terms beat today's forward for the customer.
  const lossTimesF =
    lock.side === "sell_base"
      ? lock.receiveAmount * WAD - lock.deliverAmount * f
      : lock.receiveAmount * f - lock.deliverAmount * WAD;
  const poolLoss = lossTimesF > 0n ? div(lossTimesF, f, "ceil") : 0n;
  const unwindFraction = out.venueFee + out.slippage;
  const unwindCost = div(lock.usdcNotional * unwindFraction, WAD, "ceil");
  const cost = poolLoss + unwindCost;

  // As LockManager.cancelLock splits it.
  const fromDeposit = cost < lock.deposit ? cost : lock.deposit;
  const fromCustomer = cost - fromDeposit;
  const refund = lock.deposit - fromDeposit;

  const expiryS = nowS + CANCEL_QUOTE_TTL_SECONDS;
  const message: CancelQuoteMessage = {
    lockId: lock.onchainId,
    cost,
    expiry: BigInt(expiryS),
    nonce: BigInt(`0x${randomBytes(32).toString("hex")}`),
  };
  const { digest, signature } = await d.signer.signCancel(message);

  const components: Record<string, string> = {
    spot: formatWad(spot),
    sources: sources.map((s) => `${s.source}:${formatWad(s.rate.scaled, 8)}`).join(","),
    rateBase: params.model.rateBase,
    rateQuote: params.model.rateQuote,
    remainingSeconds: String(remainingS),
    tYears: formatWad(out.t),
    forward: formatWad(out.forward),
    forwardScaled: out.forward.toString(),
    // Signed pool loss before the floor, USDC minor units (truncated toward zero; display only).
    poolLossBeforeFloor: (lossTimesF / f).toString(),
    poolGainForgone: lossTimesF < 0n ? (-lossTimesF / f).toString() : "0",
    poolLoss: poolLoss.toString(),
    venueFeeBps: formatWad(out.venueFee * 10_000n, 6),
    slippageBps: formatWad(out.slippage * 10_000n, 6),
    depth: depthMinor.toString(),
    unwindCost: unwindCost.toString(),
    cost: cost.toString(),
    paramsVersion: String(version),
  };

  return {
    lockId: lock.onchainId,
    cost,
    poolLoss,
    unwindCost,
    fromDeposit,
    fromCustomer,
    refund,
    expiry: new Date(expiryS * 1000),
    nonce: message.nonce,
    message,
    digest,
    signature,
    signer: d.signer.address,
    paramsVersion: version,
    components,
  };
}
