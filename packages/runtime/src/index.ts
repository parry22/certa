/**
 * Shared process plumbing for WeaveOS services and workers: config, logging, Redis,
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

/**
 * Redis client for BullMQ and long-lived work. maxRetriesPerRequest: null is required by
 * BullMQ workers, which means commands wait forever while Redis is down: never use this
 * client for health checks (see createHealthRedis).
 */
export function createRedis(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null, lazyConnect: true });
}

/**
 * Redis client for health checks: fails fast instead of queueing commands while
 * disconnected, so a ping answers (or errors) promptly when Redis is down.
 */
export function createHealthRedis(url: string): Redis {
  const redis = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: HEALTH_CHECK_TIMEOUT_MS,
  });
  // Connection errors surface as a failing check; don't crash on an unhandled 'error'.
  redis.on("error", () => {});
  return redis;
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

/** A check that takes longer than this is reported as failing. */
export const HEALTH_CHECK_TIMEOUT_MS = 2_000;

/** Resolve to `check()`'s result, or false if it throws or takes longer than `ms`. */
export async function checkWithTimeout(check: HealthCheck, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(check)
        .then(
          (ok) => ok === true,
          () => false,
        ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The part of a BullMQ Worker the health check reads. */
export interface RunnableWorker {
  isRunning(): boolean;
  closing?: Promise<void> | undefined;
}

/** Healthy only while the worker is running and has not started closing. */
export function workerRunning(worker: RunnableWorker): HealthCheck {
  return async () => worker.isRunning() && worker.closing === undefined;
}

export interface HealthReport {
  status: "ok" | "degraded";
  service: string;
  env: string;
  productName: string;
  checks: Record<string, "ok" | "fail">;
}

/**
 * Run every check concurrently. A check fails if it returns false, throws, or does not
 * answer within `timeoutMs`, so a hung dependency can never hang /health.
 */
export async function runHealthChecks(
  service: string,
  config: CertaConfig,
  checks: Record<string, HealthCheck>,
  { timeoutMs = HEALTH_CHECK_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<HealthReport> {
  const results = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      const ok = await checkWithTimeout(check, timeoutMs);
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
    try {
      const body = await report();
      res.writeHead(body.status === "ok" ? 200 : 503, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    } catch {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "degraded" }));
    }
  });
  server.listen(port, "127.0.0.1");
  return server;
}

/** Stop accepting connections and wait for open ones to finish. */
export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeIdleConnections();
  });
}

/** The logging surface onShutdown needs; satisfied by pino and Fastify loggers. */
export interface MinimalLogger {
  info(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export interface ShutdownOptions {
  /** Exit 1 if `close` has not finished after this long. Default 10 s. */
  timeoutMs?: number;
  /** For tests; defaults to process.exit. */
  exit?: (code: number) => void;
}

export const SHUTDOWN_TIMEOUT_MS = 10_000;

/**
 * The signal handler behind onShutdown. The first signal runs `close` once and exits 0
 * when it finishes, or 1 if it throws or overruns `timeoutMs`. A second signal while
 * closing forces exit 1 at once.
 */
export function createShutdownHandler(
  log: MinimalLogger,
  close: () => Promise<void>,
  { timeoutMs = SHUTDOWN_TIMEOUT_MS, exit = (code) => process.exit(code) }: ShutdownOptions = {},
): (signal: string) => Promise<void> {
  let closing = false;
  return async (signal: string) => {
    if (closing) {
      log.error({ signal }, "second signal during shutdown, forcing exit");
      exit(1);
      return;
    }
    closing = true;
    log.info({ signal, timeoutMs }, "shutting down");
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
      timer.unref();
    });
    try {
      const result = await Promise.race([close().then(() => "closed" as const), timedOut]);
      if (result === "timeout") {
        log.error({ timeoutMs }, "shutdown timed out, forcing exit");
        exit(1);
      } else {
        exit(0);
      }
    } catch (err) {
      log.error({ err }, "error during shutdown");
      exit(1);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Run `close` once on SIGINT/SIGTERM, then exit (see createShutdownHandler). */
export function onShutdown(
  log: MinimalLogger,
  close: () => Promise<void>,
  opts: ShutdownOptions = {},
): void {
  const handler = createShutdownHandler(log, close, opts);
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
  // BullMQ opens its own connections; this one only answers health checks.
  const healthRedis = createHealthRedis(config.redisUrl);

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
    runHealthChecks(opts.name, config, {
      redis: () => pingRedis(healthRedis),
      worker: workerRunning(worker),
    }),
  );

  // Services add their own resources (timers, DB, queues) with onClose; those close first.
  const cleanups: Array<() => Promise<void> | void> = [];
  onShutdown(log, async () => {
    for (const fn of cleanups.reverse()) await fn();
    await Promise.all([closeServer(health), worker.close()]);
    healthRedis.disconnect();
  });

  await worker.waitUntilReady();
  log.info(
    { queue: opts.name, health: `http://127.0.0.1:${opts.healthPort}/health` },
    "worker ready",
  );
  const onClose = (fn: () => Promise<void> | void) => {
    cleanups.push(fn);
  };
  return { config, log, worker, healthRedis, health, onClose };
}
