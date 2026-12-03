/**
 * indexer worker. Mirrors LockManager events into Postgres (chain_event, lock), links them to the
 * public API's locks (with their lock.* webhook events) and queues a hedger run for every pair
 * whose locks changed. Settlement, RiskManager, CertaPool and
 * HedgeVault events are recorded into chain_event, each from its own cursor.
 */
import { Queue } from "bullmq";
import { loadConfig } from "@certa/config";
import { createDb, requireAppRole } from "@certa/db";
import { Indexer, RpcLogSource, eventStreams, publicClient } from "@certa/hedging";
import { linkLockChange } from "@certa/platform";
import { startWorker } from "@certa/runtime";
import type { Address } from "viem";

const POLL_MS = Number(process.env.INDEXER_POLL_MS ?? 2_000);

const config = loadConfig();
const lockManager = config.contracts.LockManager as Address | undefined;
const db = createDb(config.databaseUrl);
await requireAppRole(db, config.env);
const hedgerQueue = new Queue("hedger", { connection: { url: config.redisUrl } });

const { log, onClose } = await startWorker({
  name: "indexer",
  healthPort: Number(process.env.HEALTH_PORT ?? 4013),
});

if (!lockManager) {
  log.warn("No LockManager in config (deploy the contracts first); nothing to index.");
} else {
  const indexer = new Indexer({
    db,
    transact: (fn) => db.$transaction((tx) => fn(tx)),
    source: new RpcLogSource(publicClient(config.chain.rpcUrl)),
    chainId: config.chain.id,
    lockManager,
    startBlock: BigInt(process.env.INDEXER_START_BLOCK ?? 0),
    // Arc finalises in one block; one confirmation guards against an RPC node that is behind.
    confirmations: BigInt(process.env.INDEXER_CONFIRMATIONS ?? (config.env === "local" ? 0 : 1)),
    batchBlocks: BigInt(process.env.INDEXER_BATCH_BLOCKS ?? 2_000),
    streams: eventStreams(config.contracts),
    // Public API locks follow the chain, and their lock.* webhooks are queued, in the same
    // transaction as the mirror.
    onLockChange: async (tx, change) => {
      await linkLockChange(tx, change, new Date());
    },
    onLockEvent: async (pair) => {
      await hedgerQueue.add(
        "lock-event",
        { pair },
        { removeOnComplete: 1_000, removeOnFail: 1_000 },
      );
    },
  });
  // One database per deployment: refuse to start rather than mix two LockManagers' locks.
  await indexer.assertOwnDatabase();
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    indexer
      .poll()
      .then((n) => {
        if (n > 0) log.info({ logs: n }, "indexed");
      })
      .catch((err) => log.error({ err }, "index poll failed"))
      .finally(() => {
        running = false;
      });
  }, POLL_MS);
  log.info(
    {
      lockManager,
      streams: eventStreams(config.contracts).map((st) => st.contract),
      chainId: config.chain.id,
      pollMs: POLL_MS,
    },
    "indexing",
  );
  onClose(() => clearInterval(timer));
}

onClose(async () => {
  await hedgerQueue.close();
  await db.$disconnect();
});
