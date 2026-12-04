import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "@certa/db";
import {
  LOCK_MANAGER_EVENTS,
  RISK_MANAGER_EVENTS,
  SETTLEMENT_EVENTS,
  WINDOW_LOCK_ID_OFFSET,
  WINDOW_LOCK_MANAGER_EVENTS,
  pairIdOf,
} from "./chain.js";
import { PrismaLockSource, type Db } from "./prisma.js";
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type Address, type Hex } from "viem";
import { Indexer, eventStreams, type RawLog } from "./indexer.js";

try {
  process.loadEnvFile("../../.env");
} catch {
  // no .env: the tests skip
}
const url = process.env.DATABASE_URL;
const ROLLBACK = new Error("rollback");
const LM = "0x00000000000000000000000000000000000000aa" as Address;
const CHAIN = 999_002;

function encode(
  eventName: "LockCreated" | "LockCancelled" | "LockClosed" | "MaturityAdvanced",
  args: Record<string, unknown>,
) {
  const item = getAbiItem({ abi: LOCK_MANAGER_EVENTS, name: eventName }) as {
    inputs: readonly { name?: string; type: string; indexed?: boolean }[];
  };
  const topics = encodeEventTopics({ abi: LOCK_MANAGER_EVENTS, eventName, args } as never) as [
    Hex,
    ...Hex[],
  ];
  const inputs = item.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(inputs, inputs.map((i) => args[i.name!]) as never);
  return { topics, data };
}

let txSeq = 0;
function log(block: bigint, index: number, e: { topics: [Hex, ...Hex[]]; data: Hex }): RawLog {
  return {
    blockNumber: block,
    blockTimestamp: new Date(Number(block) * 1000),
    transactionHash: `0x${(++txSeq).toString(16).padStart(64, "0")}`,
    logIndex: index,
    address: LM,
    topics: e.topics,
    data: e.data,
  };
}

const customer = "0x00000000000000000000000000000000000000c1" as Address;
function created(id: bigint, side: 0 | 1, usdc: bigint) {
  const lock = {
    customer,
    receiver: customer,
    pairId: pairIdOf("USDC/EURC"),
    side,
    status: 1,
    createdAt: 1_000n,
    maturity: 1_000n + 86_400n,
    deliverToken: customer,
    receiveToken: customer,
    deliverAmount: side === 0 ? usdc : (usdc * 918n) / 1000n,
    receiveAmount: side === 0 ? (usdc * 918n) / 1000n : usdc,
    rate: 918_000_000_000_000_000n,
    usdcNotional: usdc,
    deposit: usdc / 20n,
    reserve: usdc / 10n,
    partnerId: `0x${"0".repeat(64)}` as Hex,
  };
  return encode("LockCreated", {
    lockId: id,
    customer,
    pairId: lock.pairId,
    lock,
    fee: usdc / 1000n,
    partnerMarkup: 0n,
    quoteNonce: id,
  });
}

describe.skipIf(!url)("indexer", { timeout: 30_000 }, () => {
  const db = createDb(url ?? "");
  afterAll(() => db.$disconnect());

  async function inTx(fn: (tx: Db) => Promise<void>) {
    await expect(
      db.$transaction(
        async (tx) => {
          await fn(tx);
          throw ROLLBACK;
        },
        { timeout: 25_000, maxWait: 10_000 },
      ),
    ).rejects.toBe(ROLLBACK);
  }

  it("mirrors creates and closes, once, and hands each touched pair to the hedger", async () => {
    await inTx(async (tx) => {
      let head = 20n;
      const logs = [
        log(10n, 0, created(1n, 0, 300_000_000_000n)),
        log(11n, 0, created(2n, 1, 100_000_000_000n)),
        log(12n, 0, encode("LockClosed", { lockId: 2n, status: 3 })),
        log(12n, 1, encode("LockCancelled", { lockId: 2n, cost: 5n, refunded: 1n })),
        log(18n, 0, encode("LockClosed", { lockId: 1n, status: 2 })), // beyond the confirmations at first
      ];
      const hedged: string[] = [];
      const changes: Array<{ kind: string; quoteNonce?: bigint; status?: string }> = [];
      const indexer = new Indexer({
        db: tx,
        transact: (fn) => fn(tx),
        source: {
          head: async () => head,
          logs: async (_a, from, to) =>
            logs.filter((l) => l.blockNumber >= from && l.blockNumber <= to),
        },
        chainId: CHAIN,
        lockManager: LM,
        startBlock: 5n,
        confirmations: 3n,
        batchBlocks: 4n,
        onLockEvent: async (pair) => {
          hedged.push(pair);
        },
        onLockChange: async (_tx, c) => {
          changes.push({
            kind: c.kind,
            ...(c.kind === "created"
              ? { quoteNonce: c.quoteNonce }
              : c.kind === "closed"
                ? { status: c.status }
                : {}),
          });
        },
      });

      expect(await indexer.poll()).toBe(4); // blocks 5–17: everything but block 18
      // The public API hears of each change once, in the batch's transaction.
      expect(changes).toEqual([
        { kind: "created", quoteNonce: 1n },
        { kind: "created", quoteNonce: 2n },
        // cancelLock emits LockClosed and LockCancelled: both are reported, the API dedupes.
        { kind: "closed", status: "cancelled" },
        { kind: "closed", status: "cancelled" },
      ]);
      const locks = new PrismaLockSource(tx, CHAIN);
      const all = await locks.all();
      expect(
        all.map((l) => [l.key, l.side, l.status, l.usdcNotional, l.eurcAmount]).sort(),
      ).toEqual([
        [`${CHAIN}:1`, "sell_base", "active", 300_000_000_000n, 275_400_000_000n],
        [`${CHAIN}:2`, "buy_base", "cancelled", 100_000_000_000n, 91_800_000_000n],
      ]);
      expect(hedged.length).toBeGreaterThan(0);
      expect(await indexer.cursor(tx)).toBe(17n);

      // Replaying the same blocks changes nothing.
      await tx.indexerCursor.update({ where: { id: indexer.cursorId }, data: { blockNumber: 4n } });
      expect(await indexer.poll()).toBe(4);
      expect(await tx.chainEvent.count({ where: { chainId: CHAIN } })).toBe(4);
      expect(changes).toHaveLength(4); // replays are not reported again

      head = 25n;
      await indexer.poll();
      expect((await locks.active()).map((l) => l.key)).toEqual([]);
      expect((await locks.all()).find((l) => l.key === `${CHAIN}:1`)!.status).toBe("settled");
    });
  });

  it("moves a lock's maturity on the sandbox's MaturityAdvanced, once", async () => {
    await inTx(async (tx) => {
      const logs = [
        log(10n, 0, created(1n, 0, 1_000_000n)),
        log(
          11n,
          0,
          encode("MaturityAdvanced", { lockId: 1n, fromMaturity: 87_400n, toMaturity: 2_000n }),
        ),
      ];
      const changes: Array<{ kind: string; mirrorId: string }> = [];
      const indexer = new Indexer({
        db: tx,
        transact: (fn) => fn(tx),
        source: {
          head: async () => 20n,
          logs: async (_a, from, to) =>
            logs.filter((l) => l.blockNumber >= from && l.blockNumber <= to),
        },
        chainId: CHAIN,
        lockManager: LM,
        startBlock: 5n,
        confirmations: 0n,
        batchBlocks: 100n,
        onLockEvent: async () => {},
        onLockChange: async (_tx, c) => {
          changes.push({ kind: c.kind, mirrorId: c.mirrorId });
        },
      });
      await indexer.poll();
      const row = await tx.lock.findUniqueOrThrow({
        where: { chainId_onchainId: { chainId: CHAIN, onchainId: "1" } },
      });
      expect(row.maturity.getTime()).toBe(2_000_000);
      expect(row.status).toBe("active");
      expect(changes).toEqual([
        { kind: "created", mirrorId: row.id },
        { kind: "maturity", mirrorId: row.id },
      ]);

      await tx.indexerCursor.update({ where: { id: indexer.cursorId }, data: { blockNumber: 4n } });
      await indexer.poll();
      expect(changes).toHaveLength(2);
    });
  });

  it("records Settlement, RiskManager and other streams from their own cursors", async () => {
    await inTx(async (tx) => {
      const SETTLEMENT = "0x00000000000000000000000000000000000000bb" as Address;
      const RISK = "0x00000000000000000000000000000000000000cc" as Address;
      const at = (address: Address, l: RawLog): RawLog => ({ ...l, address });
      const paused = encodeEventTopics({
        abi: RISK_MANAGER_EVENTS,
        eventName: "Paused",
        args: { by: customer },
      }) as [Hex, ...Hex[]];
      const settledTopics = encodeEventTopics({
        abi: SETTLEMENT_EVENTS,
        eventName: "LockSettled",
        args: { lockId: 1n, receiver: customer },
      }) as [Hex, ...Hex[]];
      const settledData = encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }, { type: "uint256" }],
        [customer, 918n, 1_000n],
      );
      const logs = [
        at(RISK, log(7n, 0, { topics: paused, data: "0x" })),
        // An event outside the stream's ABI (an ERC-20 Transfer topic) is skipped.
        at(RISK, log(7n, 1, { topics: [`0x${"ab".repeat(32)}`], data: "0x" })),
        at(SETTLEMENT, log(8n, 0, { topics: settledTopics, data: settledData })),
      ];
      const indexer = new Indexer({
        db: tx,
        transact: (fn) => fn(tx),
        source: {
          head: async () => 20n,
          logs: async (address, from, to) =>
            logs.filter(
              (l) => l.address === address && l.blockNumber >= from && l.blockNumber <= to,
            ),
        },
        chainId: CHAIN,
        lockManager: LM,
        startBlock: 5n,
        confirmations: 0n,
        batchBlocks: 100n,
        onLockEvent: async () => {},
        streams: eventStreams({ Settlement: SETTLEMENT, RiskManager: RISK }),
      });
      expect(await indexer.poll()).toBe(3);
      const rows = await tx.chainEvent.findMany({
        where: { chainId: CHAIN },
        orderBy: { blockNumber: "asc" },
      });
      expect(rows.map((r) => [r.contract, r.name])).toEqual([
        ["RiskManager", "Paused"],
        ["Settlement", "LockSettled"],
      ]);
      expect(rows[1]!.args).toMatchObject({ lockId: "1", receiveAmount: "918", delivered: "1000" });
      expect(await indexer.cursor(tx, Indexer.cursorOf(CHAIN, "RiskManager", RISK))).toBe(20n);
      // Replays are harmless.
      await tx.indexerCursor.updateMany({ where: { chainId: CHAIN }, data: { blockNumber: 4n } });
      await indexer.poll();
      expect(await tx.chainEvent.count({ where: { chainId: CHAIN } })).toBe(2);
    });
  });
  it("mirrors window locks from WindowLockManager: the window, each drawdown, the remainder", async () => {
    await inTx(async (tx) => {
      const WLM = "0x00000000000000000000000000000000000000dd" as Address;
      const wencode = (eventName: string, args: Record<string, unknown>) => {
        const item = getAbiItem({ abi: WINDOW_LOCK_MANAGER_EVENTS, name: eventName } as never) as {
          inputs: readonly { name?: string; type: string; indexed?: boolean }[];
        };
        const topics = encodeEventTopics({
          abi: WINDOW_LOCK_MANAGER_EVENTS,
          eventName,
          args,
        } as never) as [Hex, ...Hex[]];
        const inputs = item.inputs.filter((i) => !i.indexed);
        const data = encodeAbiParameters(inputs, inputs.map((i) => args[i.name!]) as never);
        return { topics, data };
      };
      const id = WINDOW_LOCK_ID_OFFSET + 1n;
      const usdc = 1_000_000_000n; // 1,000 USDC, sell_base at 0.918
      const c = created(id, 0, usdc); // same event and tuple as LockManager's
      const at = (l: RawLog): RawLog => ({ ...l, address: WLM });
      const logs = [
        at(log(10n, 0, c)),
        at(log(10n, 1, wencode("LockWindow", { lockId: id, windowStart: 500n }))),
        at(
          log(
            11n,
            0,
            wencode("LockDrawdown", {
              lockId: id,
              usdcAmount: 250_000_000n,
              deliverAmount: 250_000_000n,
              receiveAmount: 229_500_000n,
              depositReleased: 12_500_000n,
              reserve: 75_000_000n,
            }),
          ),
        ),
        at(
          log(
            12n,
            0,
            wencode("LockDrawdown", {
              lockId: id,
              usdcAmount: 750_000_000n,
              deliverAmount: 750_000_000n,
              receiveAmount: 688_500_000n,
              depositReleased: 37_500_000n,
              reserve: 0n,
            }),
          ),
        ),
        at(log(12n, 1, wencode("LockClosed", { lockId: id, status: 2 }))),
      ];
      const changes: string[] = [];
      const hedged: string[] = [];
      const indexer = new Indexer({
        db: tx,
        transact: (fn) => fn(tx),
        source: {
          head: async () => 20n,
          logs: async (address, from, to) =>
            logs.filter(
              (l) => l.address === address && l.blockNumber >= from && l.blockNumber <= to,
            ),
        },
        chainId: CHAIN,
        lockManager: LM,
        windowLockManager: WLM,
        startBlock: 5n,
        confirmations: 0n,
        batchBlocks: 1n, // one block per batch: the mirror is checked between drawdowns below
        onLockEvent: async (pair) => {
          hedged.push(pair);
        },
        onLockChange: async (t, ch) => {
          // A window lock is reported once its window is known.
          const row = await t.lock.findUniqueOrThrow({ where: { id: ch.mirrorId } });
          changes.push(`${ch.kind}:${row.windowStart?.getTime() ?? "none"}:${row.usdcNotional}`);
        },
      });
      expect(await indexer.poll()).toBe(5);
      expect(changes).toEqual([
        "created:500000:1000000000",
        "drawdown:500000:750000000",
        "drawdown:500000:0",
        "closed:500000:0",
      ]);
      const row = await tx.lock.findUniqueOrThrow({
        where: { chainId_onchainId: { chainId: CHAIN, onchainId: id.toString() } },
      });
      expect(row).toMatchObject({ kind: "window", status: "settled", drawdowns: 2 });
      expect(row.drawnUsdc.toFixed()).toBe("1000000000");
      for (const f of ["usdcNotional", "deliverAmount", "receiveAmount", "deposit", "reserve"]) {
        expect((row as unknown as Record<string, { toFixed(): string }>)[f]!.toFixed()).toBe("0");
      }
      const rows = await tx.lockDrawdown.findMany({
        where: { lockId: row.id },
        orderBy: { seq: "asc" },
      });
      expect(rows.map((r) => [r.seq, r.usdcAmount.toFixed(), r.reserveAfter.toFixed()])).toEqual([
        [1, "250000000", "75000000"],
        [2, "750000000", "0"],
      ]);
      expect(hedged).toContain("USDC/EURC");
      expect(await indexer.cursor(tx, indexer.windowCursorId!)).toBe(20n);
      // Replays change nothing.
      await tx.indexerCursor.update({
        where: { id: indexer.windowCursorId! },
        data: { blockNumber: 4n },
      });
      await indexer.poll();
      expect(await tx.lockDrawdown.count({ where: { lockId: row.id } })).toBe(2);
      expect(changes).toHaveLength(4);
      const contracts = await tx.chainEvent.findMany({ where: { chainId: CHAIN } });
      expect(new Set(contracts.map((e) => e.contract))).toEqual(new Set(["WindowLockManager"]));
    });
  });

  it("refuses a database that already mirrors another LockManager's locks on the chain", async () => {
    await inTx(async (tx) => {
      const deps = (lockManager: Address) => ({
        db: tx,
        transact: <T>(fn: (t: Db) => Promise<T>) => fn(tx),
        source: {
          head: async () => 20n,
          logs: async (address: Address, from: bigint, to: bigint) =>
            address === LM
              ? [log(10n, 0, created(1n, 0, 1_000_000n))].filter(
                  (l) => l.blockNumber >= from && l.blockNumber <= to,
                )
              : [],
        },
        chainId: CHAIN,
        lockManager,
        startBlock: 5n,
        confirmations: 0n,
        batchBlocks: 100n,
        onLockEvent: async () => {},
      });
      const first = new Indexer(deps(LM));
      await first.assertOwnDatabase(); // an empty database is fine
      await first.poll();
      await first.assertOwnDatabase(); // and so is its own
      // Lock ids restart at 1 in every deployment, so a second LockManager (the sandbox
      // deployment, or a redeploy on a restarted local chain) would collide with these rows.
      const other = "0x00000000000000000000000000000000000000bb" as Address;
      await expect(new Indexer(deps(other)).assertOwnDatabase()).rejects.toThrow(
        /already mirrors locks of LockManager 0x0+aa/,
      );
    });
  });
});
