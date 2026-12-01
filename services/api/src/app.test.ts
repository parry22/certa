import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { createAdapters, type FxVenue } from "@certa/adapters";
import { buildApi } from "./app.js";

const env = { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" };
const opts = { localDeploymentsFile: null };
const config = loadConfig(env, opts);
const up = { db: async () => true, redis: async () => true };

// Generous timeout: the first Fastify inject is slow while the whole repo builds in parallel.
describe("GET /health", { timeout: 15_000 }, () => {
  it("returns 200 with the wired-in adapter kinds when dependencies are up", async () => {
    const app = buildApi({ config, adapters: createAdapters(config), checks: up });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: "ok",
      service: "api",
      productName: "Certa",
      chainId: 31337,
      adapters: {
        priceFeed: "mock",
        fxVenue: "mock",
        kyb: "mock",
        walletScreening: "mock",
        email: "mock",
        yieldSource: "mock",
      },
      checks: { db: "ok", redis: "ok", "adapter:fxVenue": "ok" },
    });
  });

  it("returns 503 when a dependency is down", async () => {
    const app = buildApi({
      config,
      adapters: createAdapters(config),
      checks: { db: async () => false },
    });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json().checks.db).toBe("fail");
  });

  it("reports a not-configured real adapter as a failing stub, not as its config mode", async () => {
    const real = loadConfig({ ...env, CERTA_ADAPTER_FX_VENUE: "real" }, opts);
    const app = buildApi({ config: real, adapters: createAdapters(real), checks: up });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.adapters.fxVenue).toBe("stub");
    expect(body.adapters.kyb).toBe("mock");
    expect(body.checks["adapter:fxVenue"]).toBe("fail");
    expect(body.checks["adapter:kyb"]).toBe("ok");
  });

  it("is healthy with a registered real adapter", async () => {
    const real = loadConfig({ ...env, CERTA_ADAPTER_FX_VENUE: "real" }, opts);
    const fake = { name: "fake-real" } as unknown as FxVenue;
    const adapters = createAdapters(real, { real: { fxVenue: () => fake } });
    const res = await buildApi({ config: real, adapters, checks: up }).inject({
      method: "GET",
      url: "/health",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().adapters.fxVenue).toBe("real");
  });
});
