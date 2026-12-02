/**
 * Mirrors LockManager events into Postgres: every log once into `chain_event`, and the `lock`
 * table kept in step (created, cancelled, settled, defaulted). After each batch commits, the
 * pairs it touched are handed to the hedger.
 *
 * It reads from a cursor up to `head − confirmations`, in block ranges, and commits each
 * range in one transaction with the cursor, so a crash replays at most one range and replays
 * are harmless (logs are unique by chain, tx and index; lock updates are idempotent).
 * The contracts stay the source of truth; reconciliation checks this mirror against them.
 */
import type { Prisma } from "@certa/db";
import {
  LOCK_MANAGER_EVENTS,
  lockKey,
  pairOfId,
  sideOf,
  statusOf,
  type OnchainLock,
} from "./chain.js";
import type { Db } from "./prisma.js";
import type { Pair } from "@certa/types";
import { decodeEventLog, type Address, type Hex, type Log, type PublicClient } from "viem";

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

export class Indexer {
  readonly cursorId: string;
  constructor(private readonly d: IndexerDeps) {
    this.cursorId = `${d.chainId}:LockManager:${d.lockManager.toLowerCase()}`;
  }

  async cursor(db: Db = this.d.db): Promise<bigint> {
    const c = await db.indexerCursor.findUnique({ where: { id: this.cursorId } });
    return c ? c.blockNumber : this.d.startBlock - 1n;
  }

  /** Index everything confirmed so far. Returns the number of logs applied. */
  async poll(): Promise<number> {
    const head = await this.d.source.head();
    const safe = head - this.d.confirmations;
    let applied = 0;
    let from = (await this.cursor()) + 1n;
    while (from <= safe) {
      const to = from + this.d.batchBlocks - 1n < safe ? from + this.d.batchBlocks - 1n : safe;
      const logs = await this.d.source.logs(this.d.lockManager, from, to);
      const pairs = await this.d.transact(async (tx) => {
        const touched = new Set<Pair>();
        for (const log of logs.sort((a, b) =>
          a.blockNumber === b.blockNumber
            ? a.logIndex - b.logIndex
            : a.blockNumber < b.blockNumber
              ? -1
              : 1,
        )) {
          const pair = await this.#apply(tx, log);
          if (pair) touched.add(pair);
        }
        await tx.indexerCursor.upsert({
          where: { id: this.cursorId },
          create: { id: this.cursorId, chainId: this.d.chainId, blockNumber: to },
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

  /** Apply one log; returns the pair whose exposure it changed, if any. */
  async #apply(tx: Db, log: RawLog): Promise<Pair | null> {
    let ev;
    try {
      ev = decodeEventLog({ abi: LOCK_MANAGER_EVENTS, topics: log.topics, data: log.data });
    } catch {
      return null; // an event the engine does not use (KybSet, PairSet, ParamsSet)
    }
    const created = await tx.chainEvent.createMany({
      data: [
        {
          chainId: this.d.chainId,
          blockNumber: log.blockNumber,
          txHash: log.transactionHash,
          logIndex: log.logIndex,
          contract: "LockManager",
          name: ev.eventName,
          args: jsonArgs(ev.args),
        },
      ],
      skipDuplicates: true,
    });
    if (created.count === 0) return null; // seen before: already applied

    const id = ev.args.lockId;
    const where = { chainId_onchainId: { chainId: this.d.chainId, onchainId: id.toString() } };
    if (ev.eventName === "LockCreated") {
      const l = ev.args.lock as OnchainLock;
      const pair = pairOfId(l.pairId);
      if (pair === null)
        throw new Error(`Lock ${lockKey(this.d.chainId, id)} is on an unknown pair ${l.pairId}`);
      await tx.lock.create({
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
        },
      });
      return pair;
    }
    const status = ev.eventName === "LockCancelled" ? "cancelled" : statusOf(ev.args.status);
    if (status === "none" || status === "active") return null;
    const row = await tx.lock.update({
      where,
      data: { status, closedAt: log.blockTimestamp, closeTx: log.transactionHash },
    });
    return row.pair as Pair;
  }
}
