import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { closeServer, startHealthServer, type HealthReport } from "@certa/runtime";
import { serveHealth } from "./health.js";

const base: HealthReport = {
  status: "ok",
  service: "risk",
  env: "local",
  productName: "WeaveOS",
  checks: { redis: "ok", worker: "ok" },
};
const drift = {
  checkedAt: "2026-12-03T06:00:00.000Z",
  ok: false,
  differences: [
    {
      field: "risk.poolReserveBps",
      source: "LockManager.params().reserveBps",
      config: "1000",
      chain: "500",
    },
  ],
  error: null,
};

describe("risk /health", () => {
  let server: ReturnType<typeof startHealthServer> | null = null;
  afterEach(async () => {
    if (server) await closeServer(server);
    server = null;
  });

  async function get(path: string) {
    const port = (server!.address() as AddressInfo).port;
    return fetch(`http://127.0.0.1:${port}${path}`);
  }

  it("adds the config-vs-chain check without changing the status", async () => {
    server = startHealthServer(0, async () => base);
    await once(server, "listening");
    serveHealth(
      server,
      async () => base,
      () => drift,
    );
    const res = await get("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...base, configVsChain: drift });
    expect((await get("/other")).status).toBe(404);
  });

  it("answers 503 when a dependency check fails, and null when there is no chain", async () => {
    server = startHealthServer(0, async () => base);
    await once(server, "listening");
    serveHealth(
      server,
      async () => ({ ...base, status: "degraded", checks: { redis: "fail", worker: "ok" } }),
      () => null,
    );
    const res = await get("/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: "degraded", configVsChain: null });
  });
});
