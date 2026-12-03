import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "@certa/db";
import { LOCK_MANAGER_EVENTS, RISK_MANAGER_EVENTS, SETTLEMENT_EVENTS, pairIdOf } from "./chain.js";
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
  eventName: "LockCreated" | "LockCancelled" | "LockClosed",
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
            ...(c.kind === "created" ? { quoteNonce: c.quoteNonce } : { status: c.status }),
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
});
