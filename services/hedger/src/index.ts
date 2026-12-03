/**
 * hedger worker. Keeps each pair's venue hedge at −(net exposure): a run on every lock event
 * from the indexer's queue, a sweep every 10 seconds, margin kept in band, and position and
 * funding snapshots every minute. While venues are mocks it also runs the risk loop, since a
 * mock venue's state lives in this process.
 */
import { systemClock } from "@certa/adapters";
import { loadConfig } from "@certa/config";
import { createDb, requireAppRole } from "@certa/db";
import { wireEngine } from "@certa/hedging";
import { createLogger, createRedis, startWorker } from "@certa/runtime";
import type { Pair } from "@certa/types";
import { RedisPairLock } from "./pair-lock.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
await requireAppRole(db, config.env);
const redis = createRedis(config.redisUrl);
const engine = wireEngine(config, db, systemClock);

const hedge = engine.hedgeLoop(new RedisPairLock(redis), createLogger("hedger", config));
const { log, onClose } = await startWorker({
  name: "hedger",
  healthPort: Number(process.env.HEALTH_PORT ?? 4010),
  processor: async (job) => {
    const pair = (job.data as { pair: Pair }).pair;
    const r = await hedge.onLockEvent(pair);
    return r
      ? { pair, gap: r.gap.toString(), orders: r.orders.length, skipped: r.skipped ?? null }
      : { pair, skipped: "locked" };
  },
});
hedge.start();
log.info({ venues: engine.venues.map((v) => v.name), pairs: engine.pairs }, "hedging");
onClose(() => hedge.stop());

const inProcessRisk = engine.mockVenues && process.env.RISK_IN_PROCESS !== "false";
if (inProcessRisk) {
  const loop = hedge;
  const risk = engine.riskLoop(log, async () => loop.lastFailedTopUps);
  risk.loop.start();
  log.info("risk loop running in the hedger process (mock venues)");
  onClose(() => risk.loop.stop());
}

onClose(async () => {
  await db.$disconnect();
  redis.disconnect();
});
