/**
 * The keeper's jobs (Phase 4). Each is one pass, safe to run again after a crash and safe to
 * run on two keepers at once: every state change is a conditional update, and an event is
 * emitted only by the pass whose update took effect, in the same transaction. An
 * `organisationId`, where a job takes one, limits the pass to that tenant (tests).
 */
import { recoverAddress, type Hex } from "viem";
import type { PrismaClient } from "@certa/db";
import {
  emit,
  lockData,
  quoteData,
  rateMoveBps,
  sandboxToolsAllowed,
  type Db,
  type Mode,
} from "@certa/platform";
import { depositAlarm, markToMarket, shiftedFeeds, type MarkDeps } from "@certa/quoting";
import type { PAIRS } from "@certa/types";

export const DAY_MS = 86_400_000;

/** What the jobs need from the chain. The real one is in chain.ts; tests pass a fake. */
export interface KeeperChain {
  chainId: number;
  /** LockManager.quoteNonceUsed. */
  quoteNonceUsed(nonce: bigint): Promise<boolean>;
  /**
   * Settlement.settle as KEEPER, simulated first and sent only if the simulation passes (the
   * customer has approved the delivery and holds it). Returns why it was not sent otherwise.
   */
  trySettle(lockId: bigint): Promise<{ sent: Hex } | { refused: string }>;
  /** Settlement.defaultableAt: maturity plus the lock's grace, unix seconds. */
  defaultableAt(lockId: bigint): Promise<number>;
  /** Settlement.settleDefault as KEEPER. Throws if it reverted. */
  settleDefault(lockId: bigint): Promise<Hex>;
  /** The latest block's timestamp, unix seconds: the clock the contracts check. */
  chainTime(): Promise<number>;
}

export interface Log {
  info(o: object, msg: string): void;
  warn(o: object, msg: string): void;
  error(o: object, msg: string): void;
}

/**
 * A /v1 lock still pending this long after its quote expired never reached the chain:
 * LockManager refuses an expired quote, and the margin covers a chain clock a little behind
 * ours and the indexer's lag.
 */
export const QUOTE_EXPIRY_MARGIN_MS = 2 * 60_000;

/**
 * quote.expired: a quote accepted with POST /v1/locks whose transaction never reached the
 * chain before the quote expired. The lock becomes expired and the event carries the Quote.
 * Checked against LockManager's nonce first, so a lock the indexer has not caught up with is
 * left for it to link.
 */
export async function expireQuotes(
  db: PrismaClient,
  chain: Pick<KeeperChain, "quoteNonceUsed">,
  now: Date,
  organisationId?: string,
): Promise<number> {
  const pending = await db.apiLock.findMany({
    where: { status: "pending", organisationId },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  if (pending.length === 0) return 0;
  const quotes = new Map(
    (await db.quote.findMany({ where: { id: { in: pending.map((a) => a.quoteId) } } })).map((q) => [
      q.id,
      q,
    ]),
  );
  let expired = 0;
  for (const a of pending) {
    const q = quotes.get(a.quoteId);
    if (!q || q.expiry.getTime() + QUOTE_EXPIRY_MARGIN_MS > now.getTime()) continue;
    if (await chain.quoteNonceUsed(BigInt(q.nonce.toFixed()))) continue;
    const signer = await recoverAddress({ hash: q.digest as Hex, signature: q.signature as Hex });
    await db.$transaction(async (tx) => {
      const n = await tx.apiLock.updateMany({
        where: { id: a.id, status: "pending" },
        data: { status: "expired" },
      });
      if (n.count === 0) return;
      expired++;
      await emit(
        tx,
        {
          organisationId: a.organisationId,
          mode: a.mode as Mode,
          type: "quote.expired",
          data: quoteData({ ...q, mode: a.mode }, "expired", signer),
        },
        now,
      );
    });
  }
  return expired;
}

/** lock.maturing goes out at these times before maturity. */
export const MATURING_NOTICES = [
  { tag: "3d", beforeMs: 3 * DAY_MS },
  { tag: "1d", beforeMs: DAY_MS },
] as const;

/**
 * lock.maturing, 3 days and 1 day before maturity. A lock already inside both windows when
 * first seen (a short tenor, or a keeper that was down) gets one event, not two; each notice
 * is recorded in maturingSent so it goes out once.
 */
export async function sendMaturing(
  db: PrismaClient,
  chainId: number,
  now: Date,
  organisationId?: string,
): Promise<number> {
  const widest = Math.max(...MATURING_NOTICES.map((n) => n.beforeMs));
  const due = await db.apiLock.findMany({
    where: {
      organisationId,
      status: "active",
      maturity: { gt: now, lte: new Date(now.getTime() + widest) },
    },
    take: 500,
  });
  let sent = 0;
  for (const a of due) {
    const left = a.maturity.getTime() - now.getTime();
    const crossed = MATURING_NOTICES.filter((n) => left <= n.beforeMs).map((n) => n.tag);
    if (crossed.every((t) => a.maturingSent.includes(t))) continue;
    const next = [...new Set([...a.maturingSent, ...crossed])];
    await db.$transaction(async (tx) => {
      // Only the pass that saw the list as it was may add to it.
      const n = await tx.apiLock.updateMany({
        where: { id: a.id, status: "active", maturingSent: { equals: a.maturingSent } },
        data: { maturingSent: next },
      });
      if (n.count === 0) return;
      sent++;
      await emit(tx, await lockEvent(tx, a.id, "lock.maturing", chainId), now);
    });
  }
  return sent;
}

/**
 * deposit.low (decision P7): the lock's mark-to-market against the customer has reached 80%
 * of its deposit. Fires once, re-arms below 60%. A warning only: deposits are fixed in v1.
 * A lock whose price cannot be read this pass (a stale feed) is skipped, not failed.
 */
export async function markDeposits(
  db: PrismaClient,
  mark: MarkDeps,
  chainId: number,
  now: Date,
  log: Log,
  organisationId?: string,
): Promise<{ fired: number; rearmed: number; skipped: number }> {
  const open = await db.apiLock.findMany({
    where: { organisationId, status: "active", lockId: { not: null }, maturity: { gt: now } },
    take: 500,
  });
  const out = { fired: 0, rearmed: 0, skipped: 0 };
  if (open.length === 0) return out;
  const quotes = new Map(
    (await db.quote.findMany({ where: { id: { in: open.map((a) => a.quoteId) } } })).map((q) => [
      q.id,
      q,
    ]),
  );
  // A sandbox rate move (decision X8) shifts one organisation's marks; never outside the sandbox.
  const sandbox = sandboxToolsAllowed(mark.config.env);
  const moves = new Map<string, number>();
  const moveOf = async (org: string) => {
    if (!sandbox) return 0;
    if (!moves.has(org)) moves.set(org, await rateMoveBps(db, org, now));
    return moves.get(org)!;
  };
  for (const a of open) {
    const q = quotes.get(a.quoteId);
    if (!q) continue;
    let loss: bigint;
    try {
      const bps = await moveOf(a.organisationId);
      loss = (
        await markToMarket(
          bps === 0 ? mark : { ...mark, priceFeeds: shiftedFeeds(mark.priceFeeds, bps) },
          {
            pair: q.pair as (typeof PAIRS)[number],
            side: q.side as "sell_base" | "buy_base",
            deliverAmount: BigInt(q.deliverAmount.toFixed()),
            receiveAmount: BigInt(q.receiveAmount.toFixed()),
            usdcNotional: BigInt(q.usdcNotional.toFixed()),
            // The lock's, not the quote's: the sandbox can move it (time travel).
            maturity: a.maturity,
          },
        )
      ).customerLoss;
    } catch (err) {
      out.skipped++;
      log.warn({ err, lock: a.id }, "cannot mark lock this pass");
      continue;
    }
    const action = depositAlarm(loss, BigInt(q.deposit.toFixed()), a.depositLowArmed);
    if (action === "none") continue;
    await db.$transaction(async (tx) => {
      const n = await tx.apiLock.updateMany({
        where: { id: a.id, status: "active", depositLowArmed: action === "fire" },
        data: { depositLowArmed: action === "rearm" },
      });
      if (n.count === 0) return;
      if (action === "rearm") {
        out.rearmed++;
        return;
      }
      out.fired++;
      await emit(tx, await lockEvent(tx, a.id, "deposit.low", chainId), now);
    });
  }
  return out;
}

/**
 * Settlement at maturity and defaults after grace (decision P8), over every active lock the
 * indexer has mirrored, /v1 or not. Each pass tries to settle each matured lock (simulated
 * first, so a customer without the approval or the balance costs no gas); the indexer then
 * mirrors the close and sends lock.settled. Once the lock's grace has passed on the chain's
 * clock and it still cannot settle, it defaults: automatically outside production, and in
 * production only after a person confirms (logged here, never sent).
 */
export async function settleMatured(
  db: PrismaClient,
  chain: KeeperChain,
  env: string,
  now: Date,
  log: Log,
): Promise<{ settled: number; defaulted: number; waiting: number; needsPerson: number }> {
  const matured = await db.lock.findMany({
    where: { chainId: chain.chainId, status: "active", maturity: { lte: now } },
    orderBy: { maturity: "asc" },
    take: 200,
  });
  const out = { settled: 0, defaulted: 0, waiting: 0, needsPerson: 0 };
  if (matured.length === 0) return out;
  const chainNow = await chain.chainTime();
  for (const l of matured) {
    const lockId = BigInt(l.onchainId.toFixed());
    try {
      const r = await chain.trySettle(lockId);
      if ("sent" in r) {
        out.settled++;
        log.info({ lockId: lockId.toString(), tx: r.sent }, "settled at maturity");
        continue;
      }
      const defaultAt = await chain.defaultableAt(lockId);
      if (chainNow < defaultAt) {
        out.waiting++;
        continue;
      }
      if (env === "production") {
        out.needsPerson++;
        log.warn(
          { lockId: lockId.toString(), reason: r.refused },
          "grace has passed and the lock cannot settle: a person must confirm the default",
        );
        continue;
      }
      const tx = await chain.settleDefault(lockId);
      out.defaulted++;
      log.warn({ lockId: lockId.toString(), tx, reason: r.refused }, "defaulted after grace");
    } catch (err) {
      log.error({ err, lockId: lockId.toString() }, "settlement pass failed for lock");
    }
  }
  return out;
}

/** The Lock object of a /v1 lock as an event, read inside the event's transaction. */
async function lockEvent(
  tx: Db,
  apiLockId: string,
  type: "lock.maturing" | "deposit.low",
  chainId: number,
) {
  const a = await tx.apiLock.findUniqueOrThrow({ where: { id: apiLockId } });
  const q = await tx.quote.findUniqueOrThrow({ where: { id: a.quoteId } });
  const m = a.lockId ? await tx.lock.findUnique({ where: { id: a.lockId } }) : null;
  return {
    organisationId: a.organisationId,
    mode: a.mode as Mode,
    type,
    data: lockData(a, q, m, chainId),
  };
}

/**
 * The on-chain stand-in feeds (PushedPriceFeed, 8 decimals) that OracleAdapter reads on Arc
 * testnet. The real one is in chain.ts; tests pass a fake.
 */
export interface FeedChain {
  /** latestRoundData of each feed: answer in 8 decimals, updatedAt in unix seconds. */
  latest(): Promise<{ feed: string; answer: bigint; updatedAt: number }[]>;
  /** PushedPriceFeed.push(answer) as FEEDER. Throws if it reverted. */
  push(feed: string, answer: bigint): Promise<Hex>;
  /** The latest block's timestamp, unix seconds: the clock OracleAdapter checks. */
  chainTime(): Promise<number>;
}

/** A third of OracleAdapter's 3600-second staleness limit, so a missed pass or two is harmless. */
export const FEED_PUSH_MAX_AGE_S = 1_200;
/** Well inside OracleAdapter's 15 bps feed agreement and LockManager's 300 bps quote check. */
export const FEED_PUSH_DEVIATION_BPS = 5n;
const E10 = 10n ** 10n;

/** A 1e18-scaled rate in the feeds' 8 decimals, rounded half up. */
export function rateToE8(scaled: bigint): bigint {
  return (scaled + E10 / 2n) / E10;
}

/**
 * Sandbox only (decision 2026-12-03): keeps the stand-in feeds in step with the mock prices the
 * API quotes on, so LockManager's oracle check passes and marks agree with quotes. `spot` is
 * the mid the quoting engine uses (both feeds checked, then averaged). Both feeds are pushed
 * together whenever either is old or off by 5 bps, so they never disagree with each other.
 */
export async function pushFeeds(
  spot: () => Promise<bigint>,
  chain: FeedChain,
  log: Log,
): Promise<{ pushed: number }> {
  const target = rateToE8(await spot());
  if (target <= 0n) throw new Error(`Mock price ${target} (8 dp) is not positive: not pushing it.`);
  const [now, feeds] = await Promise.all([chain.chainTime(), chain.latest()]);
  const due = feeds.some((f) => {
    // OracleAdapter rejects these as InvalidPrice: no price, or one stamped after the chain's clock.
    if (f.answer <= 0n || f.updatedAt === 0 || f.updatedAt > now) return true;
    if (now - f.updatedAt >= FEED_PUSH_MAX_AGE_S) return true;
    const diff = f.answer > target ? f.answer - target : target - f.answer;
    return diff * 10_000n >= target * FEED_PUSH_DEVIATION_BPS;
  });
  if (!due) return { pushed: 0 };
  for (const f of feeds) {
    const tx = await chain.push(f.feed, target);
    log.info({ feed: f.feed, answer: target.toString(), tx }, "stand-in feed pushed");
  }
  return { pushed: feeds.length };
}
