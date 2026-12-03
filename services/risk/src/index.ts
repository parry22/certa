/**
 * risk worker. Every 10 seconds: exposure, margin, feeds, venues, pool and the day's P&L
 * against the risk rules; soft breaches alert and widen quote buffers, hard breaches pause
 * new locks and page. Reconciles chain, database and venues once a day and on demand (a
 * "reconcile" job on this queue).
 *
 * While venues are mocks their state lives in the hedger process, which runs this loop and
 * the daily reconciliation itself (without the venue check); this worker then only serves
 * /health and the config check.
 *
 * In both cases it compares the config with the deployed contracts at start and every hour
 * (soft risk event per field that differs; never pauses), and reports the result in /health.
 */
import { systemClock } from "@certa/adapters";
import { loadConfig } from "@certa/config";
import { createDb, requireAppRole } from "@certa/db";
import { dailyReconciliation, wireEngine } from "@certa/hedging";
import { pingRedis, runHealthChecks, startWorker, workerRunning } from "@certa/runtime";
import { serveHealth } from "./health.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
await requireAppRole(db, config.env);
const engine = wireEngine(config, db, systemClock);

let reconcile: (() => Promise<unknown>) | null = null;
const { log, onClose, health, healthRedis, worker } = await startWorker({
  name: "risk",
  healthPort: Number(process.env.HEALTH_PORT ?? 4011),
  processor: async (job) => {
    if (job.name !== "reconcile") return { ignored: job.name };
    if (!reconcile)
      throw new Error(
        "Reconciliation runs here with real venues; with mock venues it runs daily in the hedger",
      );
    return reconcile();
  },
});

const configCheck = engine.configCheck(log);
if (configCheck) {
  configCheck.start();
  onClose(() => configCheck.stop());
} else {
  log.info("No deployed contracts in the config: the config-vs-chain check is off.");
}
serveHealth(
  health,
  () =>
    runHealthChecks("risk", config, {
      redis: () => pingRedis(healthRedis),
      worker: workerRunning(worker),
    }),
  () => configCheck?.status() ?? null,
);

if (engine.mockVenues) {
  log.info("Venues are mocks: the risk loop runs inside the hedger process. Nothing to do here.");
} else {
  const risk = engine.riskLoop(log, engine.failedTopUpsFromDb());
  risk.loop.start();
  onClose(() => risk.loop.stop());
  if (risk.reconciler) {
    const daily = dailyReconciliation(risk.reconciler, log);
    reconcile = daily.run;
    onClose(() => daily.stop());
  }
}

onClose(() => db.$disconnect());
