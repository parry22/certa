/**
 * Window lock drawdowns (2026-12-04, docs/decisions.md "Window locks"). Inside its window a
 * window lock's customer settles part of the notional early, at the locked rate, any number of
 * times: `POST /v1/locks/{id}/drawdowns` returns the two transactions (approve the delivery,
 * WindowSettlement.drawdown) or sends them from the managed wallet. The indexer records each
 * LockDrawdown, shrinks the lock to its remainder and sends `lock.drawdown`;
 * `GET /v1/locks/{id}/drawdowns` lists them.
 *
 * The amounts answered are computed as WindowLockManager.recordDrawdown computes them, from the
 * remainder the API knows; the chain's are final (they differ only if another drawdown lands
 * first, in which case the chain refuses or the event says what moved).
 */
import { encodeFunctionData, type Hex } from "viem";
import { WAD } from "@certa/pricing-model";
import { audit, drawdownData } from "@certa/platform";
import { ApiError, wrongState } from "./errors.js";
import {
  LOCK_ABI,
  WINDOW_LOCK_ABI,
  loadLock,
  managedKey,
  mirrorFor,
  sendManaged,
  type LockDeps,
  type TxCall,
} from "./locks.js";
import { page, pageArgs, type PageQuery } from "./pagination.js";
import type { V1Router } from "./router.js";

type Execution = "unsigned" | "managed";

const big = (d: { toFixed(): string }) => BigInt(d.toFixed());

export interface Remainder {
  side: "sell_base" | "buy_base";
  rate: bigint;
  usdcNotional: bigint;
  deliverAmount: bigint;
  receiveAmount: bigint;
  deposit: bigint;
}

export interface DrawdownAmounts {
  usdcAmount: bigint;
  deliverAmount: bigint;
  receiveAmount: bigint;
  depositReleased: bigint;
}

/**
 * WindowLockManager.recordDrawdown's arithmetic: the other leg at the locked rate, rounded
 * against the customer and capped at what remains; the deposit released pro rata (rounded
 * down); everything left when the drawdown takes the whole remainder. Null when the chain
 * would refuse (zero, more than remains, or too small to move either leg).
 */
export function drawdownAmounts(l: Remainder, usdcAmount: bigint): DrawdownAmounts | null {
  if (usdcAmount <= 0n || usdcAmount > l.usdcNotional) return null;
  if (usdcAmount === l.usdcNotional) {
    return {
      usdcAmount,
      deliverAmount: l.deliverAmount,
      receiveAmount: l.receiveAmount,
      depositReleased: l.deposit,
    };
  }
  const exact = usdcAmount * l.rate;
  let deliverAmount: bigint;
  let receiveAmount: bigint;
  if (l.side === "sell_base") {
    deliverAmount = usdcAmount;
    const r = exact / WAD;
    receiveAmount = r < l.receiveAmount ? r : l.receiveAmount;
  } else {
    receiveAmount = usdcAmount;
    const ceil = (exact + WAD - 1n) / WAD;
    deliverAmount = ceil < l.deliverAmount ? ceil : l.deliverAmount;
  }
  if (deliverAmount === 0n || receiveAmount === 0n) return null;
  return {
    usdcAmount,
    deliverAmount,
    receiveAmount,
    depositReleased: (l.deposit * usdcAmount) / l.usdcNotional,
  };
}

const show = (d: DrawdownAmounts) => ({
  usdcAmount: d.usdcAmount.toString(),
  deliverAmount: d.deliverAmount.toString(),
  receiveAmount: d.receiveAmount.toString(),
  depositReleased: d.depositReleased.toString(),
});

export function registerDrawdowns(r: V1Router, d: LockDeps): void {
  r.op<{ usdcAmount: string; execution?: Execution }, { id: string }>(
    "createDrawdown",
    { kind: "principal", scope: "lock" },
    async (c) => {
      const chain = d.chain;
      if (!chain?.windowSettlement) {
        throw new ApiError(
          503,
          "UNAVAILABLE",
          "Window locks are not available in this environment yet: no WindowSettlement is configured.",
        );
      }
      const p = c.principal;
      const { a, q, m: indexed } = await loadLock(c.db, p, c.params.id);
      if (a.status !== "active") {
        throw wrongState(`Only an active lock can be drawn down; this one is ${a.status}.`);
      }
      // Confirmed from its managed receipt but not indexed yet: wait for the mirror row.
      const m = await mirrorFor(c.db, a, indexed, d.mirrorWaitMs);
      if (m.kind !== "window" || !m.windowStart) {
        throw wrongState(
          "Only a window lock can be drawn down. Quote with windowStart to get one; this lock settles at maturity.",
        );
      }
      // The chain checks the same against its own clock; refused here first, in plain words.
      const now = chain.time ? new Date(Number(await chain.time()) * 1000) : c.now;
      if (now < m.windowStart) {
        throw wrongState(
          `This lock's window opens at ${m.windowStart.toISOString()}; draw down from then.`,
        );
      }
      if (now >= m.maturity) {
        throw wrongState(
          "This lock has matured: settle what is left (POST /v1/locks/{id}/settle) instead.",
        );
      }
      // Sized from the chain where it can be read: the mirror trails a drawdown the indexer
      // has not seen yet, and the contract computes from its own state.
      const onchain = chain.windowRemainder ? await chain.windowRemainder(big(m.onchainId)) : null;
      const remainder: Remainder = {
        side: q.side as Remainder["side"],
        rate: onchain?.rate ?? big(m.rate),
        usdcNotional: onchain?.usdcNotional ?? big(m.usdcNotional),
        deliverAmount: onchain?.deliverAmount ?? big(m.deliverAmount),
        receiveAmount: onchain?.receiveAmount ?? big(m.receiveAmount),
        deposit: onchain?.deposit ?? big(m.deposit),
      };
      if (remainder.usdcNotional === 0n) {
        throw wrongState("Everything on this lock has been drawn down; it is settled.");
      }
      const usdcAmount = BigInt(c.body.usdcAmount);
      const amounts = drawdownAmounts(remainder, usdcAmount);
      if (!amounts) {
        throw new ApiError(
          422,
          "INVALID_REQUEST",
          usdcAmount > remainder.usdcNotional
            ? `Only ${remainder.usdcNotional} USDC minor units are left on this lock.`
            : "That amount is too small to move either leg at the locked rate.",
          "usdcAmount",
          { remaining: remainder.usdcNotional.toString() },
        );
      }
      const onchainId = big(m.onchainId);
      const token = q.side === "sell_base" ? chain.usdc : chain.eurc;
      const calls: TxCall[] = [
        {
          to: token,
          data: encodeFunctionData({
            abi: LOCK_ABI,
            functionName: "approve",
            args: [chain.windowSettlement, amounts.deliverAmount],
          }),
          description: `Approve WindowSettlement to take this drawdown's delivery: ${amounts.deliverAmount} minor units.`,
        },
        {
          to: chain.windowSettlement,
          data: encodeFunctionData({
            abi: WINDOW_LOCK_ABI,
            functionName: "drawdown",
            args: [onchainId, usdcAmount],
          }),
          description: `Draw down ${usdcAmount} USDC minor units at the locked rate: deliver, receive and get that share of the deposit back.`,
        },
      ];
      const execution = c.body.execution ?? "unsigned";
      let submitted: Hex[] = [];
      if (execution === "managed") {
        const key = await managedKey(c.db, d, p, a.customerId, q.customer);
        submitted = await sendManaged(chain, key, calls);
        await c.db.apiLock.update({
          where: { id: a.id },
          data: { submittedTxs: [...a.submittedTxs, ...submitted] },
        });
      }
      const after = {
        usdcNotional: (remainder.usdcNotional - amounts.usdcAmount).toString(),
        deliverAmount: (remainder.deliverAmount - amounts.deliverAmount).toString(),
        receiveAmount: (remainder.receiveAmount - amounts.receiveAmount).toString(),
        deposit: (remainder.deposit - amounts.depositReleased).toString(),
      };
      await audit(c.db, p, "lock.drawdown_requested", `api_lock:${a.id}`, {
        after: { ...show(amounts), remaining: after, execution, submitted },
      });
      return {
        status: 200,
        body: {
          lockId: a.id,
          ...show(amounts),
          remaining: after,
          transactions:
            execution === "managed"
              ? []
              : calls.map((x) => ({
                  chainId: chain.chainId,
                  to: x.to,
                  data: x.data,
                  value: "0",
                  description: x.description,
                })),
          submitted,
        },
      };
    },
  );

  r.op<unknown, { id: string }, PageQuery>(
    "listDrawdowns",
    { kind: "principal", scope: "read", customerToken: true },
    async (c) => {
      const { m } = await loadLock(c.db, c.principal, c.params.id);
      if (!m) return { status: 200, body: { data: [], hasMore: false, nextCursor: null } };
      const scope = { lockId: m.id };
      const args = await pageArgs(c.query, (id) =>
        c.db.lockDrawdown.findFirst({
          where: { id, ...scope },
          select: { id: true, createdAt: true },
        }),
      );
      const rows = await c.db.lockDrawdown.findMany({
        ...args,
        where: { ...scope, ...args.where },
      });
      return { status: 200, body: page(rows, c.query, drawdownData) };
    },
  );
}
