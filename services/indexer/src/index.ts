/**
 * indexer worker. Mirrors contract events into the database (Phase 4).
 * Phase 0: skeleton only — consumes its queue, logs jobs and serves /health.
 */
import { startWorker } from "@certa/runtime";

await startWorker({ name: "indexer", healthPort: Number(process.env.HEALTH_PORT ?? 4013) });
