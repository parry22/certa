import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "@certa/config";
import {
  closeServer,
  createHealthRedis,
  createRedis,
  createShutdownHandler,
  pingRedis,
  runHealthChecks,
  startHealthServer,
  workerRunning,
} from "./index.js";

const config = loadConfig(
  { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" },
  { localDeploymentsFile: null },
);
const never = () => new Promise<boolean>(() => {});
/** A port nothing listens on: connections are refused at once. */
const DEAD_REDIS = "redis://127.0.0.1:1";

describe("runHealthChecks", () => {
  it("is ok when every check passes", async () => {
    const r = await runHealthChecks("api", config, {
      db: async () => true,
      redis: async () => true,
    });
    expect(r).toMatchObject({ status: "ok", service: "api", env: "local", productName: "WeaveOS" });
  });

  it("is degraded when a check fails or throws", async () => {
    const r = await runHealthChecks("api", config, {
      db: async () => false,
      redis: async () => {
        throw new Error("boom");
      },
    });
    expect(r.status).toBe("degraded");
    expect(r.checks).toEqual({ db: "fail", redis: "fail" });
  });

  // `never` never settles, so reaching the assertions at all proves the timeout fired. No
  // wall-clock assertion: those flake when the whole repo builds in parallel.
  it("reports a check that never answers as failing once it times out", async () => {
    const r = await runHealthChecks(
      "api",
      config,
      { db: async () => true, redis: never },
      { timeoutMs: 50 },
    );
    expect(r.status).toBe("degraded");
    expect(r.checks).toEqual({ db: "ok", redis: "fail" });
  });

  it("reports a check that throws synchronously as failing", async () => {
    const r = await runHealthChecks("api", config, {
      db: () => {
        throw new Error("sync boom");
      },
    });
    expect(r.checks).toEqual({ db: "fail" });
  });

  it("does not hang on a BullMQ-style Redis client while Redis is down", async () => {
    const bull = createRedis(DEAD_REDIS);
    bull.on("error", () => {});
    try {
      const r = await runHealthChecks(
        "api",
        config,
        { redis: () => pingRedis(bull) },
        { timeoutMs: 200 },
      );
      expect(r.checks).toEqual({ redis: "fail" });
    } finally {
      bull.disconnect();
    }
  });
});

describe("createHealthRedis", () => {
  it("fails a ping fast when Redis is unreachable", async () => {
    const redis = createHealthRedis(DEAD_REDIS);
    try {
      // Without the fix the second ping queues behind the reconnect forever, so the test
      // would hit its own timeout; no wall-clock assertion (it flakes under load).
      expect(await pingRedis(redis)).toBe(false);
      // A second ping while reconnecting must not queue behind the reconnect either.
      expect(await pingRedis(redis)).toBe(false);
    } finally {
      redis.disconnect();
    }
  });
});

describe("workerRunning", () => {
  it("fails unless the worker is running and not closing", async () => {
    expect(await workerRunning({ isRunning: () => true })()).toBe(true);
    expect(await workerRunning({ isRunning: () => false })()).toBe(false);
    expect(await workerRunning({ isRunning: () => true, closing: Promise.resolve() })()).toBe(
      false,
    );
  });
});

describe("startHealthServer", () => {
  const get = async (server: ReturnType<typeof startHealthServer>) => {
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const { port } = server.address() as AddressInfo;
    return fetch(`http://127.0.0.1:${port}/health`);
  };

  it("answers 503 when a check hangs, and 200 when all pass", async () => {
    const down = startHealthServer(0, () =>
      runHealthChecks("keeper", config, { redis: never }, { timeoutMs: 50 }),
    );
    try {
      const res = await get(down);
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ status: "degraded", checks: { redis: "fail" } });
    } finally {
      await closeServer(down);
    }

    const up = startHealthServer(0, () =>
      runHealthChecks("keeper", config, { worker: workerRunning({ isRunning: () => true }) }),
    );
    try {
      expect((await get(up)).status).toBe(200);
    } finally {
      await closeServer(up);
    }
  });

  it("answers 503 if building the report throws", async () => {
    const server = startHealthServer(0, async () => {
      throw new Error("boom");
    });
    try {
      expect((await get(server)).status).toBe(503);
    } finally {
      await closeServer(server);
    }
  });
});

describe("createShutdownHandler", () => {
  const log = () => ({ info: vi.fn(), error: vi.fn() });

  it("closes once and exits 0", async () => {
    const exit = vi.fn();
    const close = vi.fn(async () => {});
    await createShutdownHandler(log(), close, { exit })("SIGTERM");
    expect(close).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("exits 1 when close throws", async () => {
    const exit = vi.fn();
    await createShutdownHandler(
      log(),
      async () => {
        throw new Error("boom");
      },
      { exit },
    )("SIGTERM");
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("exits 1 when close overruns the timeout", async () => {
    const exit = vi.fn();
    const l = log();
    await createShutdownHandler(l, () => new Promise(() => {}), { exit, timeoutMs: 20 })("SIGTERM");
    expect(exit).toHaveBeenCalledWith(1);
    expect(l.error).toHaveBeenCalledWith({ timeoutMs: 20 }, "shutdown timed out, forcing exit");
  });

  it("forces exit 1 on a second signal while closing", async () => {
    const exit = vi.fn();
    const close = vi.fn(() => new Promise<void>(() => {}));
    const handler = createShutdownHandler(log(), close, { exit, timeoutMs: 60_000 });
    void handler("SIGTERM");
    await handler("SIGINT");
    expect(close).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(1);
    expect(exit).not.toHaveBeenCalledWith(0);
  });
});
