/**
 * keeper worker. Settles locks at maturity and handles defaults (Phase 1/4).
 * Phase 0: skeleton only — consumes its queue, logs jobs and serves /health.
 */
import { startWorker } from "@certa/runtime";

await startWorker({ name: "keeper", healthPort: Number(process.env.HEALTH_PORT ?? 4012) });
