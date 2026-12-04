/**
 * Per-lock hedge reports from the database (GET /v1/sandbox/hedge/report): a /v1 lock, its
 * quote's components, and the hedger's orders around it.
 *
 * The hedger trades the pool's net book, not lock by lock, so a lock's slice is found by time:
 * its entry is the first filled order in the hedge's direction after the lock was made, its exit
 * the first filled order the other way after it closed (each within ten minutes). In the
 * sandbox, with HEDGE_MIN_NOTIONAL_MINOR low and locks made one at a time (the scenario runner),
 * those are this lock's own orders. When the pool's other locks net a lock's hedge away and no
 * exit order follows, the slice is marked at the market instead (basis "mark").
 */
import type { PrismaClient } from "@certa/db";
import {
  attribute,
  sliceSize,
  wadOf,
  type AttributedLock,
  type HedgeLeg,
  type LockAttribution,
} from "./attribution.js";
import type { LockSide } from "./exposure.js";

const big = (d: { toFixed(): string }) => BigInt(d.toFixed());
const WINDOW_MS = 10 * 60_000;
/** Chain and server clocks differ by a little: look this far before the lock's time. */
const SKEW_MS = 5_000;
const YEAR_MS = 365n * 24n * 3_600_000n;

/** Locks the scenario runner makes carry this `reference` prefix; only they are listed publicly. */
export const DEMO_REFERENCE_PREFIX = "hedge-demo:";

export interface LockHedgeReport extends LockAttribution {
  lockId: string;
  onchainId: string | null;
  reference: string | null;
  status: string;
  openedAt: Date | null;
  closedAt: Date | null;
  maturity: Date;
  /** The EURC leg: what the customer receives on sell_base, delivers on buy_base. */
  eurcAmount: bigint;
  /** The quote's pricing components as stored (decimal strings), when the lock has a quote. */
  quote: { spot: string; forward: string; hedgeCostBps: string; bufferBps: string } | null;
  entryMid: bigint | null;
  entryAt: Date | null;
  exitAt: Date | null;
  /** settled: marked at the exit order's mid. mark: marked at the market now. */
  basis: "settled" | "mark" | "pending";
}

export interface ReportDeps {
  /** The market mid now (EURC per USDC, 18 decimals), for locks or slices still open. */
  markMid: () => Promise<bigint>;
  /** The simulated venue's funding, annual bps (signed: positive means longs pay). */
  fundingBps: number;
  now: () => Date;
}

type Db = Pick<PrismaClient, "apiLock" | "quote" | "lock" | "hedgeOrder">;

interface OrderRow {
  avgRate: { toFixed(): string } | null;
  filled: { toFixed(): string };
  fee: { toFixed(): string };
  reason: unknown;
  createdAt: Date;
}

const legOf = (o: OrderRow | null): HedgeLeg | null => {
  if (!o || o.avgRate === null) return null;
  const mid = (o.reason as { mid?: string } | null)?.mid;
  return {
    rate: big(o.avgRate),
    mid: mid && /^\d+$/.test(mid) ? BigInt(mid) : null,
    filled: big(o.filled),
    fee: big(o.fee),
    at: o.createdAt,
  };
};

async function firstOrder(db: Db, side: "buy" | "sell", from: Date): Promise<OrderRow | null> {
  return db.hedgeOrder.findFirst({
    where: {
      pair: "USDC/EURC",
      side,
      filled: { gt: 0 },
      createdAt: {
        gte: new Date(from.getTime() - SKEW_MS),
        lte: new Date(from.getTime() + WINDOW_MS),
      },
    },
    orderBy: { createdAt: "asc" },
    select: { avgRate: true, filled: true, fee: true, reason: true, createdAt: true },
  });
}

/** The report for one /v1 lock (by its id), or null when there is no such lock. */
export async function lockHedgeReport(
  db: Db,
  apiLockId: string,
  d: ReportDeps,
): Promise<LockHedgeReport | null> {
  const a = await db.apiLock.findUnique({ where: { id: apiLockId } });
  if (!a) return null;
  const q = await db.quote.findUnique({ where: { id: a.quoteId } });
  if (!q) return null;
  const m = a.lockId ? await db.lock.findUnique({ where: { id: a.lockId } }) : null;
  const side = q.side as LockSide;
  const c = q.components as Record<string, unknown>;
  const dec = (k: string) => (typeof c[k] === "string" ? (c[k] as string) : null);
  const spot = dec("spot");
  const forward = dec("forward");
  const hedgeCostBps = dec("hedgeCostBps");
  const lock: AttributedLock = {
    key: m ? `${m.chainId}:${m.onchainId.toFixed()}` : a.id,
    side,
    usdcNotional: big(q.usdcNotional),
    eurcAmount: side === "sell_base" ? big(q.receiveAmount) : big(q.deliverAmount),
    rate: big(q.rate),
    fee: big(q.fee),
    quote:
      spot && forward && hedgeCostBps
        ? {
            spot: wadOf(spot),
            forward: wadOf(forward),
            hedgeCostBps,
            bufferBps: dec("bufferBps") ?? "0",
          }
        : null,
  };
  const hedgeSide = side === "sell_base" ? "sell" : "buy";
  const unwindSide = side === "sell_base" ? "buy" : "sell";
  const opened = m ? (a.createdAt < m.openedAt ? a.createdAt : m.openedAt) : null;
  const entry = opened ? legOf(await firstOrder(db, hedgeSide, opened)) : null;
  const exitRow = m?.closedAt ? await firstOrder(db, unwindSide, m.closedAt) : null;
  const exit = legOf(exitRow);
  const markMid = exit?.mid ?? (await d.markMid());
  const end = m?.closedAt ?? d.now();
  const heldMs = entry ? BigInt(Math.max(0, end.getTime() - entry.at.getTime())) : 0n;
  const sign = side === "sell_base" ? 1n : -1n;
  // Funding accrues on the slice, sized on the lock's EURC leg at the entry fill.
  const slice = entry ? sliceSize(lock, entry.rate) : 0n;
  // Funding to 0.001 bp (the sim venue defaults to a fractional rate gap).
  const milliBps = BigInt(Math.round(d.fundingBps * 1000));
  const funding = (sign * slice * milliBps * heldMs) / (10_000_000n * YEAR_MS);
  const att = attribute({ lock, entry, exit, markMid, funding });
  return {
    ...att,
    lockId: a.id,
    onchainId: m ? m.onchainId.toFixed() : null,
    reference: a.reference,
    status: a.status,
    openedAt: m?.openedAt ?? null,
    closedAt: m?.closedAt ?? null,
    maturity: a.maturity,
    eurcAmount: lock.eurcAmount,
    quote:
      spot && forward && hedgeCostBps
        ? { spot, forward, hedgeCostBps, bufferBps: dec("bufferBps") ?? "0" }
        : null,
    entryMid: entry?.mid ?? null,
    entryAt: entry?.at ?? null,
    exitAt: exit?.at ?? null,
    basis: !m ? "pending" : exit ? "settled" : "mark",
  };
}

/** The newest demo locks (reference starting `hedge-demo:`), newest first. */
export async function demoHedgeReports(
  db: Db,
  limit: number,
  d: ReportDeps,
): Promise<LockHedgeReport[]> {
  const rows = await db.apiLock.findMany({
    where: { reference: { startsWith: DEMO_REFERENCE_PREFIX }, mode: "test" },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true },
  });
  const out: LockHedgeReport[] = [];
  for (const r of rows) {
    const rep = await lockHedgeReport(db, r.id, d);
    if (rep) out.push(rep);
  }
  return out;
}
