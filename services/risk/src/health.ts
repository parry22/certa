/**
 * The risk worker's /health: the runtime's checks plus the config-vs-chain check. A difference
 * is reported, not failed: it is a soft risk event, and a 503 would only get the worker
 * restarted.
 */
import type { Server } from "node:http";
import type { HealthReport } from "@certa/runtime";

/**
 * Replace the runtime's /health handler on `server` (from startWorker, which has no hook for
 * extra fields) with one that adds `configVsChain`.
 */
export function serveHealth(
  server: Server,
  report: () => Promise<HealthReport>,
  configVsChain: () => unknown,
): void {
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    if (req.url !== "/health") {
      res.writeHead(404).end();
      return;
    }
    report()
      .then((base) => {
        res.writeHead(base.status === "ok" ? 200 : 503, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...base, configVsChain: configVsChain() ?? null }));
      })
      .catch(() => {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "degraded" }));
      });
  });
}
