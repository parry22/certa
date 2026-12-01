/**
 * risk worker. Watches exposure, margin and feeds; can pause (Phase 3).
 * Phase 0: skeleton only — consumes its queue, logs jobs and serves /health.
 */
import { startWorker } from "@certa/runtime";

await startWorker({ name: "risk", healthPort: Number(process.env.HEALTH_PORT ?? 4011) });
