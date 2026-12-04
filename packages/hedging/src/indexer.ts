/**
 * Mirrors LockManager events into Postgres: every log once into `chain_event`, and the `lock`
 * table kept in step (created, cancelled, settled, defaulted). After each batch commits, the
 * pairs it touched are handed to the hedger.
 *
 * Window locks (2026-12-04) come from WindowLockManager, a second lock stream with its own
 * cursor into the same mirror: LockWindow sets the window, and each LockDrawdown shrinks the
 * row to the remainder (as getLock returns it) and adds a `lock_drawdown` row.
 *
 * The other contracts (Settlement, RiskManager, CertaPool, HedgeVault) are recorded into
 * `chain_event` only, each from its own cursor, so payouts, pauses, pool flows and hedge
 * margin moves have an append-only on-chain trail.
 *
 * It reads from a cursor up to `head − confirmations`, in block ranges, and commits each
 * range in one transaction with the cursor, so a crash replays at most one range and replays
 * are harmless (logs are unique by chain, tx and index; lock updates are idempotent).
 * The contracts stay the source of truth; reconciliation checks this mirror against them.
 */
import type { Prisma } from "@certa/db";
import {
  ESCROW_EVENTS,
  FEE_ROUTER_EVENTS,
  HEDGE_VAULT_EVENTS,
  LOCK_MANAGER_EVENTS,
  ORACLE_ADAPTER_EVENTS,
  POOL_EVENTS,
  RISK_MANAGER_EVENTS,
  SETTLEMENT_EVENTS,
  WINDOW_LOCK_MANAGER_EVENTS,
  WINDOW_SETTLEMENT_EVENTS,
  lockKey,
  pairOfId,
  sideOf,
  statusOf,
  type OnchainLock,
} from "./chain.js";
import type { Db } from "./prisma.js";
import type { Pair } from "@certa/types";
import {
  decodeEventLog,
  type Abi,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from "viem";

export interface RawLog {
  blockNumber: bigint;
  blockTimestamp: Date;
  transactionHash: Hex;
  logIndex: number;
  address: Address;
  topics: [Hex, ...Hex[]] | [];
  data: Hex;
}

/** Where logs come from: the chain in the service, a list in tests. */
export interface LogSource {
  head(): Promise<bigint>;
  logs(address: Address, from: bigint, to: bigint): Promise<RawLog[]>;
}

export class RpcLogSource implements LogSource {
  readonly #blockTimes = new Map<bigint, Date>();
  constructor(private readonly client: PublicClient) {}
  head() {
    // Uncached: viem otherwise reuses a block number for its polling interval (4 s), and the
    // indexer would stop short of blocks it could already read.
    return this.client.getBlockNumber({ cacheTime: 0 });
  }
  async logs(address: Address, from: bigint, to: bigint): Promise<RawLog[]> {
    const logs: Log[] = await this.client.getLogs({ address, fromBlock: from, toBlock: to });
    const out: RawLog[] = [];
    for (const l of logs) {
      if (l.blockNumber === null || l.transactionHash === null || l.logIndex === null) continue;
      let at = this.#blockTimes.get(l.blockNumber);
      if (!at) {
        const b = await this.client.getBlock({ blockNumber: l.blockNumber });
        at = new Date(Number(b.timestamp) * 1000);
        this.#blockTimes.set(l.blockNumber, at);
        if (this.#blockTimes.size > 1000) this.#blockTimes.clear();
      }
      out.push({
        blockNumber: l.blockNumber,
        blockTimestamp: at,
        transactionHash: l.transactionHash,
        logIndex: l.logIndex,
        address: l.address,
        topics: l.topics,
        data: l.data,
      });
    }
    return out;
  }
}

export interface IndexerDeps {
  db: Db;
  /** Runs `fn` in one transaction (db.$transaction in the service). */
  transact: <T>(fn: (tx: Db) => Promise<T>) => Promise<T>;
  source: LogSource;
  chainId: number;
  lockManager: Address;
  /** Block to start from when there is no cursor yet (the LockManager deploy block). */
  startBlock: bigint;
  confirmations: bigint;
  batchBlocks: bigint;
  /** Called once per pair after a batch that changed its locks commits. */
  onLockEvent: (pair: Pair) => Promise<void>;
  /** Other contracts whose events are recorded into chain_event (no mirror). */
  streams?: readonly EventStream[];
  /** WindowLockManager, where deployed: window locks into the same mirror, own cursor. */
  windowLockManager?: Address;
  /**
   * Called inside the batch's transaction after a lock row changes (the public API links its
   * locks and queues webhooks here), so the change and its effects commit together.
   */
  onLockChange?: (tx: Db, change: MirroredLockChange) => Promise<void>;
}

/** A change to the `lock` mirror, as onLockChange receives it. */
export type MirroredLockChange =
  | { kind: "created"; mirrorId: string; quoteNonce: bigint }
  | { kind: "closed"; mirrorId: string; status: "settled" | "cancelled" | "defaulted" }
  /** The sandbox moved the lock's maturity earlier (MaturityAdvanced). */
  | { kind: "maturity"; mirrorId: string }
  /** Part of a window lock settled early (LockDrawdown); the row holds the remainder. */
  | { kind: "drawdown"; mirrorId: string; drawdownId: string };

/** A contract whose events are recorded as they are. */
export interface EventStream {
  contract: string;
  address: Address;
  abi: Abi;
}

export const STREAM_ABIS: Record<string, Abi> = {
  Settlement: SETTLEMENT_EVENTS,
  WindowSettlement: WINDOW_SETTLEMENT_EVENTS,
  RiskManager: RISK_MANAGER_EVENTS,
  CertaPool: POOL_EVENTS,
  HedgeVault: HEDGE_VAULT_EVENTS,
  // Fees, partner markups, deposit releases and owed (deferred) payments, so every payout has
  // a trail in Postgres; and oracle configuration changes.
  FeeRouter: FEE_ROUTER_EVENTS,
  CollateralEscrow: ESCROW_EVENTS,
  OracleAdapter: ORACLE_ADAPTER_EVENTS,
};

/** The record-only streams for the contracts in config that exist. */
export function eventStreams(contracts: Record<string, string>): EventStream[] {
  return Object.entries(STREAM_ABIS)
    .filter(([name]) => contracts[name])
    .map(([contract, abi]) => ({ contract, address: contracts[contract] as Address, abi }));
}

/** JSON-safe event args: bigint as decimal strings. */
function jsonArgs(v: unknown): Prisma.InputJsonValue {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(jsonArgs);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonArgs(x)]));
  }
  return v as Prisma.InputJsonValue;
}

type LockContract = "LockManager" | "WindowLockManager";

export class Indexer {
  readonly cursorId: string;
  /** WindowLockManager's cursor, where one is configured. */
  readonly windowCursorId: string | null;
  /**
   * A window lock's LockCreated waits here for its LockWindow (the next log of the same
   * transaction, so the same batch) before the API hears of it, with the window known.
   */
  readonly #pendingWindow = new Map<string, { mirrorId: string; quoteNonce: bigint }>();
  constructor(private readonly d: IndexerDeps) {
    this.cursorId = Indexer.cursorOf(d.chainId, "LockManager", d.lockManager);
    this.windowCursorId = d.windowLockManager
      ? Indexer.cursorOf(d.chainId, "WindowLockManager", d.windowLockManager)
      : null;
  }

  static cursorOf(chainId: number, contract: string, address: Address) {
    return `${chainId}:${contract}:${address.toLowerCase()}`;
  }

  /**
   * One database per deployment. Lock ids restart at 1 in every LockManager, and the mirror,
   * ledger and hedging key locks by chain and id, so a database that already mirrors another
   * LockManager's locks on this chain (the other deployment, or a redeploy on a restarted local
   * chain) must not be shared. Call before the first poll.
   */
  async assertOwnDatabase(db: Db = this.d.db): Promise<void> {
    const prefix = `${this.d.chainId}:LockManager:`;
    const others = (
      await db.indexerCursor.findMany({ where: { id: { startsWith: prefix } } })
    ).filter((c) => c.id !== this.cursorId);
    if (others.length === 0) return;
    if ((await db.lock.count({ where: { chainId: this.d.chainId } })) === 0) return;
    const addresses = others.map((c) => c.id.slice(prefix.length)).join(", ");
    throw new Error(
      `This database already mirrors locks of LockManager ${addresses} on chain ${this.d.chainId}, ` +
        `not ${this.d.lockManager}. Use one database per deployment (for the sandbox ` +
        `deployment, its own database); for a restarted local chain, reset the local database.`,
    );
  }

  async cursor(db: Db = this.d.db, id: string = this.cursorId): Promise<bigint> {
    const c = await db.indexerCursor.findUnique({ where: { id } });
    return c ? c.blockNumber : this.d.startBlock - 1n;
  }

  /** Index everything confirmed so far, on every stream. Returns the number of logs applied. */
  async poll(): Promise<number> {
    const head = await this.d.source.head();
    const safe = head - this.d.confirmations;
    let applied = await this.#pollStream(safe, this.cursorId, this.d.lockManager, (tx, log) =>
      this.#apply(tx, log, "LockManager"),
    );
    if (this.d.windowLockManager && this.windowCursorId) {
      applied += await this.#pollStream(
        safe,
        this.windowCursorId,
        this.d.windowLockManager,
        (tx, log) => this.#apply(tx, log, "WindowLockManager"),
      );
    }
    for (const st of this.d.streams ?? []) {
      const id = Indexer.cursorOf(this.d.chainId, st.contract, st.address);
      applied += await this.#pollStream(safe, id, st.address, (tx, log) =>
        this.#record(tx, log, st),
      );
    }
    return applied;
  }

  async #pollStream(
    safe: bigint,
    cursorId: string,
    address: Address,
    apply: (tx: Db, log: RawLog) => Promise<Pair | null>,
  ): Promise<number> {
    let applied = 0;
    let from = (await this.cursor(this.d.db, cursorId)) + 1n;
    while (from <= safe) {
      const to = from + this.d.batchBlocks - 1n < safe ? from + this.d.batchBlocks - 1n : safe;
      const logs = await this.d.source.logs(address, from, to);
      const pairs = await this.d.transact(async (tx) => {
        const touched = new Set<Pair>();
        for (const log of logs.sort((a, b) =>
          a.blockNumber === b.blockNumber
            ? a.logIndex - b.logIndex
            : a.blockNumber < b.blockNumber
              ? -1
              : 1,
        )) {
          const pair = await apply(tx, log);
          if (pair) touched.add(pair);
        }
        await tx.indexerCursor.upsert({
          where: { id: cursorId },
          create: { id: cursorId, chainId: this.d.chainId, blockNumber: to },
          update: { blockNumber: to },
        });
        return touched;
      });
      applied += logs.length;
      for (const pair of pairs) await this.d.onLockEvent(pair);
      from = to + 1n;
    }
    return applied;
  }

  /** Record one log of a record-only stream. Events not in its ABI are skipped. */
  async #record(tx: Db, log: RawLog, st: EventStream): Promise<null> {
    let ev;
    try {
      ev = decodeEventLog({ abi: st.abi, topics: log.topics, data: log.data });
    } catch {
      return null; // e.g. ERC-20 Transfer and AccessControl role events
    }
    if (!ev.eventName) return null;
    await tx.chainEvent.createMany({
      data: [
        {
          chainId: this.d.chainId,
          blockNumber: log.blockNumber,
          txHash: log.transactionHash,
          logIndex: log.logIndex,
          contract: st.contract,
          name: ev.eventName,
          args: jsonArgs(ev.args ?? {}),
        },
      ],
      skipDuplicates: true,
    });
    return null;
  }

  /** Apply one log; returns the pair whose exposure it changed, if any. */
  async #apply(tx: Db, log: RawLog, contract: LockContract): Promise<Pair | null> {
    let ev;
    try {
      // WindowLockManager's ABI is LockManager's lock events plus the window ones.
      ev = decodeEventLog({
        abi: contract === "WindowLockManager" ? WINDOW_LOCK_MANAGER_EVENTS : LOCK_MANAGER_EVENTS,
        topics: log.topics,
        data: log.data,
      });
    } catch {
      return null; // AccessControl role events and the EIP-712 domain event
    }
    const created = await tx.chainEvent.createMany({
      data: [
        {
          chainId: this.d.chainId,
          blockNumber: log.blockNumber,
          txHash: log.transactionHash,
          logIndex: log.logIndex,
          contract,
          name: ev.eventName,
          args: jsonArgs(ev.args),
        },
      ],
      skipDuplicates: true,
    });
    if (created.count === 0) return null; // seen before: already applied
    // Admin events (KybSet, PairSet, ParamsSet) are recorded only.
    if (ev.eventName === "LockWindow") {
      const row = await tx.lock.update({
        where: {
          chainId_onchainId: { chainId: this.d.chainId, onchainId: ev.args.lockId.toString() },
        },
        data: { windowStart: new Date(Number(ev.args.windowStart) * 1000) },
      });
      const pending = this.#pendingWindow.get(row.id);
      if (pending) {
        this.#pendingWindow.delete(row.id);
        await this.d.onLockChange?.(tx, { kind: "created", ...pending });
      }
      return null;
    }
    if (ev.eventName === "WindowAdvanced") {
      await tx.lock.update({
        where: {
          chainId_onchainId: { chainId: this.d.chainId, onchainId: ev.args.lockId.toString() },
        },
        data: { windowStart: new Date(Number(ev.args.toWindowStart) * 1000) },
      });
      return null; // MaturityAdvanced, in the same transaction, tells the API
    }
    if (ev.eventName === "LockDrawdown") return this.#drawdown(tx, log, ev.args);
    if (ev.eventName === "MaturityAdvanced") {
      const where = {
        chainId_onchainId: { chainId: this.d.chainId, onchainId: ev.args.lockId.toString() },
      };
      const row = await tx.lock.update({
        where,
        data: { maturity: new Date(Number(ev.args.toMaturity) * 1000) },
      });
      await this.d.onLockChange?.(tx, { kind: "maturity", mirrorId: row.id });
      return null; // exposure is unchanged
    }
    if (
      ev.eventName !== "LockCreated" &&
      ev.eventName !== "LockCancelled" &&
      ev.eventName !== "LockClosed"
    ) {
      return null;
    }

    const id = ev.args.lockId;
    const where = { chainId_onchainId: { chainId: this.d.chainId, onchainId: id.toString() } };
    if (ev.eventName === "LockCreated") {
      const l = ev.args.lock as OnchainLock;
      const pair = pairOfId(l.pairId);
      if (pair === null)
        throw new Error(`Lock ${lockKey(this.d.chainId, id)} is on an unknown pair ${l.pairId}`);
      const row = await tx.lock.create({
        data: {
          chainId: this.d.chainId,
          onchainId: id.toString(),
          customer: l.customer,
          receiver: l.receiver,
          pair,
          side: sideOf(l.side),
          status: "active",
          usdcNotional: l.usdcNotional.toString(),
          deliverAmount: l.deliverAmount.toString(),
          receiveAmount: l.receiveAmount.toString(),
          rate: l.rate.toString(),
          deposit: l.deposit.toString(),
          reserve: l.reserve.toString(),
          fee: ev.args.fee.toString(),
          partnerMarkup: ev.args.partnerMarkup.toString(),
          partnerId: l.partnerId,
          openedAt: new Date(Number(l.createdAt) * 1000),
          maturity: new Date(Number(l.maturity) * 1000),
          createTx: log.transactionHash,
          ...(contract === "WindowLockManager" ? { kind: "window" } : {}),
        },
      });
      if (contract === "WindowLockManager") {
        // Reported with its LockWindow, next.
        this.#pendingWindow.set(row.id, { mirrorId: row.id, quoteNonce: ev.args.quoteNonce });
        return pair;
      }
      await this.d.onLockChange?.(tx, {
        kind: "created",
        mirrorId: row.id,
        quoteNonce: ev.args.quoteNonce,
      });
      return pair;
    }
    const status = ev.eventName === "LockCancelled" ? "cancelled" : statusOf(ev.args.status);
    if (status === "none" || status === "active") return null;
    const row = await tx.lock.update({
      where,
      data: { status, closedAt: log.blockTimestamp, closeTx: log.transactionHash },
    });
    await this.d.onLockChange?.(tx, { kind: "closed", mirrorId: row.id, status });
    return row.pair as Pair;
  }

  /**
   * A window lock drawdown: the mirror row becomes the remainder (what getLock returns), the
   * reserve is the event's, and the drawdown gets its own row. A full drawdown is followed by
   * LockClosed(Settled), which closes the row as usual.
   */
  async #drawdown(
    tx: Db,
    log: RawLog,
    a: {
      lockId: bigint;
      usdcAmount: bigint;
      deliverAmount: bigint;
      receiveAmount: bigint;
      depositReleased: bigint;
      reserve: bigint;
    },
  ): Promise<Pair> {
    const where = {
      chainId_onchainId: { chainId: this.d.chainId, onchainId: a.lockId.toString() },
    };
    const row = await tx.lock.findUniqueOrThrow({ where });
    const big = (v: { toFixed(): string }) => BigInt(v.toFixed());
    const seq = row.drawdowns + 1;
    await tx.lock.update({
      where,
      data: {
        usdcNotional: (big(row.usdcNotional) - a.usdcAmount).toString(),
        deliverAmount: (big(row.deliverAmount) - a.deliverAmount).toString(),
        receiveAmount: (big(row.receiveAmount) - a.receiveAmount).toString(),
        deposit: (big(row.deposit) - a.depositReleased).toString(),
        reserve: a.reserve.toString(),
        drawnUsdc: (big(row.drawnUsdc) + a.usdcAmount).toString(),
        drawdowns: seq,
      },
    });
    const d = await tx.lockDrawdown.create({
      data: {
        chainId: this.d.chainId,
        lockId: row.id,
        onchainId: a.lockId.toString(),
        seq,
        usdcAmount: a.usdcAmount.toString(),
        deliverAmount: a.deliverAmount.toString(),
        receiveAmount: a.receiveAmount.toString(),
        depositReleased: a.depositReleased.toString(),
        reserveAfter: a.reserve.toString(),
        txHash: log.transactionHash,
        logIndex: log.logIndex,
        at: log.blockTimestamp,
      },
    });
    await this.d.onLockChange?.(tx, { kind: "drawdown", mirrorId: row.id, drawdownId: d.id });
    return row.pair as Pair; // exposure shrank: rehedge
  }
}
