/**
 * Locks as the hedger sees them, and the net exposure they create.
 *
 * Sign convention (same as RiskManager.netExposure): positive net exposure means customers,
 * net, sell USDC to us. At maturity we then receive USDC and pay EURC, so we are long USDC
 * and short EURC; the offsetting hedge is short USDC (long EUR). Target hedge = −net.
 */
import type { Pair } from "@certa/types";

export type LockSide = "sell_base" | "buy_base";
export type LockStatus = "active" | "settled" | "cancelled" | "defaulted";

export interface LockView {
  /** "<chainId>:<onchainId>" */
  key: string;
  pair: Pair;
  side: LockSide;
  status: LockStatus;
  /** USDC leg, minor units. */
  usdcNotional: bigint;
  /** EURC leg, minor units (what the customer receives on sell_base, delivers on buy_base). */
  eurcAmount: bigint;
  /** Fee earned at creation, USDC minor units. */
  fee: bigint;
  /** Pool capital the lock reserves, USDC minor units (reconciliation checks it). */
  reserve?: bigint;
  /** Set by the mirror; reconciliation compares them with the chain. */
  deposit?: bigint;
  rate?: bigint;
  customer?: string;
  receiver?: string;
  openedAt: Date;
  maturity: Date;
  closedAt: Date | null;
}

/** Where the hedger reads locks from: the indexer's mirror in production, memory in tests. */
export interface LockSource {
  /** Locks active now, optionally on one pair. */
  active(pair?: Pair): Promise<LockView[]>;
  /** Locks that were open at any time in [from, to). */
  openDuring(from: Date, to: Date): Promise<LockView[]>;
}

/** Signed net exposure of a set of locks on one pair, USDC minor units. */
export function netExposure(locks: readonly LockView[], pair: Pair): bigint {
  let net = 0n;
  for (const l of locks) {
    if (l.pair !== pair || l.status !== "active") continue;
    net += l.side === "sell_base" ? l.usdcNotional : -l.usdcNotional;
  }
  return net;
}

/**
 * The EURC the hedge must hold long to offset a set of locks on one pair, signed minor units:
 * the pool delivers EURC on sell_base locks (so the hedge is long it) and receives it on
 * buy_base. This is the leg that carries the FX risk, so the hedger sizes on it (decision
 * 2026-12-04): a USDC-sized hedge differs from it by the rate's distance to the mid.
 */
export function eurcExposure(locks: readonly LockView[], pair: Pair): bigint {
  let eurc = 0n;
  for (const l of locks) {
    if (l.pair !== pair || l.status !== "active") continue;
    eurc += l.side === "sell_base" ? l.eurcAmount : -l.eurcAmount;
  }
  return eurc;
}

/** The hedge position (base minor units, positive = long USDC) that offsets `net`. */
export function targetHedge(net: bigint): bigint {
  return -net;
}

export const abs = (x: bigint): bigint => (x < 0n ? -x : x);

/** An in-memory lock book, for tests and the simulation. */
export class MemoryLockSource implements LockSource {
  readonly locks = new Map<string, LockView>();

  upsert(lock: LockView): void {
    this.locks.set(lock.key, lock);
  }

  close(key: string, status: Exclude<LockStatus, "active">, at: Date): void {
    const l = this.locks.get(key);
    if (!l) throw new Error(`Unknown lock ${key}`);
    this.locks.set(key, { ...l, status, closedAt: at });
  }

  async active(pair?: Pair): Promise<LockView[]> {
    return [...this.locks.values()].filter(
      (l) => l.status === "active" && (pair === undefined || l.pair === pair),
    );
  }

  async all(): Promise<LockView[]> {
    return [...this.locks.values()];
  }

  async openDuring(from: Date, to: Date): Promise<LockView[]> {
    return [...this.locks.values()].filter(
      (l) =>
        l.openedAt.getTime() < to.getTime() &&
        (l.closedAt === null || l.closedAt.getTime() > from.getTime()),
    );
  }
}
