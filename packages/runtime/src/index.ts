/**
 * Shared process plumbing for Certa services and workers: config, logging, Redis,
 * health checks and graceful shutdown. Business logic never lives here.
 */
import { createServer, type Server } from "node:http";
import { Redis } from "ioredis";
import { pino, type Logger } from "pino";
import { Worker, type Processor } from "bullmq";
import { loadConfig, type CertaConfig } from "@certa/config";

export type { Logger } from "pino";

export function createLogger(service: string, config?: CertaConfig): Logger {
  return pino({
    name: service,
    level: process.env.LOG_LEVEL ?? "info",
    base: { service, env: config?.env },
    redact: ["*.privateKey", "*.password", "*.apiKey", "*.secret", "req.headers.authorization"],
  });
}

export function createRedis(url: string): Redis {
  // maxRetriesPerRequest: null is required by BullMQ workers.
  return new Redis(url, { maxRetriesPerRequest: null, lazyConnect: true });
}

export async function pingRedis(redis: Redis): Promise<boolean> {
  try {
    if (redis.status === "wait") await redis.connect();
    return (await redis.ping()) === "PONG";
  } catch {
    return false;
  }
}

export type HealthCheck = () => Promise<boolean>;

export interface HealthReport {
  status: "ok" | "degraded";
  service: string;
  env: string;
  productName: string;
  checks: Record<string, "ok" | "fail">;
}

export async function runHealthChecks(
  service: string,
  config: CertaConfig,
  checks: Record<string, HealthCheck>,
): Promise<HealthReport> {
  const results = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      const ok = await check().catch(() => false);
      return [name, ok ? "ok" : "fail"] as const;
    }),
  );
  return {
    status: results.every(([, r]) => r === "ok") ? "ok" : "degraded",
    service,
    env: config.env,
    productName: config.productName,
    checks: Object.fromEntries(results),
  };
}

/** A minimal /health endpoint for workers that have no API of their own. */
export function startHealthServer(port: number, report: () => Promise<HealthReport>): Server {
  const server = createServer(async (req, res) => {
    if (req.url !== "/health") {
      res.writeHead(404).end();
      return;
    }
    const body = await report();
    res.writeHead(body.status === "ok" ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  server.listen(port, "127.0.0.1");
  return server;
}

/** The logging surface onShutdown needs; satisfied by pino and Fastify loggers. */
export interface MinimalLogger {
  info(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

/** Run `close` once on SIGINT/SIGTERM, then exit. */
export function onShutdown(log: MinimalLogger, close: () => Promise<void>): void {
  let closing = false;
  const handler = async (signal: string) => {
    if (closing) return;
    closing = true;
    log.info({ signal }, "shutting down");
    try {
      await close();
      process.exit(0);
    } catch (err) {
      log.error({ err }, "error during shutdown");
      process.exit(1);
    }
  };
  process.on("SIGINT", () => void handler("SIGINT"));
  process.on("SIGTERM", () => void handler("SIGTERM"));
}

export interface WorkerOptions {
  name: string;
  healthPort: number;
  /** Job processor. Phase 0 workers only log the jobs they receive. */
  processor?: Processor;
}

/**
 * Start a background worker: BullMQ consumer on queue `name`, a /health endpoint
 * and graceful shutdown. Returns once the worker is listening.
 */
export async function startWorker(opts: WorkerOptions) {
  const config = loadConfig();
  const log = createLogger(opts.name, config);
  const redis = createRedis(config.redisUrl);

  const worker = new Worker(
    opts.name,
    opts.processor ??
      (async (job) => {
        log.info({ jobId: job.id, jobName: job.name }, "job received (no handler yet)");
      }),
    { connection: { url: config.redisUrl } },
  );
  worker.on("failed", (job, err) => log.error({ jobId: job?.id, err }, "job failed"));

  const health = startHealthServer(opts.healthPort, () =>
    runHealthChecks(opts.name, config, { redis: () => pingRedis(redis) }),
  );

  onShutdown(log, async () => {
    await worker.close();
    health.close();
    redis.disconnect();
  });

  await worker.waitUntilReady();
  log.info(
    { queue: opts.name, health: `http://127.0.0.1:${opts.healthPort}/health` },
    "worker ready",
  );
  return { config, log, worker, redis, health };
}
