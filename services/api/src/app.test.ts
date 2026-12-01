import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { buildApi } from "./app.js";

const config = loadConfig({ DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" });

describe("GET /health", () => {
  it("returns 200 with adapter modes when dependencies are up", async () => {
    const app = buildApi({ config, checks: { db: async () => true, redis: async () => true } });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: "ok",
      service: "api",
      productName: "Certa",
      chainId: 31337,
      adapters: { fxVenue: "mock", kyb: "mock" },
    });
  });

  it("returns 503 when a dependency is down", async () => {
    const app = buildApi({ config, checks: { db: async () => false } });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    expect(res.json().checks).toEqual({ db: "fail" });
  });
});
