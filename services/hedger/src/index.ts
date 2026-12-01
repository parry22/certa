/**
 * hedger worker. Opens, adjusts and closes hedges; nets exposure (Phase 3).
 * Phase 0: skeleton only — consumes its queue, logs jobs and serves /health.
 */
import { startWorker } from "@certa/runtime";

await startWorker({ name: "hedger", healthPort: Number(process.env.HEALTH_PORT ?? 4010) });
