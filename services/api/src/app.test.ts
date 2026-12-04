import { describe, expect, it } from "vitest";
import { loadConfig } from "@certa/config";
import { createAdapters, type FxVenue } from "@certa/adapters";
import { MemoryReconciliationStore, MemoryRiskEventStore } from "@certa/hedging";
import { buildApi, trustProxyFrom } from "./app.js";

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
      productName: "WeaveOS",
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

describe("behind a proxy", { timeout: 15_000 }, () => {
  const clientIp = async (trustProxy?: string | false) => {
    const app = buildApi({
      config,
      adapters: createAdapters(config),
      checks: up,
      ...(trustProxy !== undefined ? { trustProxy } : {}),
    });
    app.get("/ip", async (req) => ({ ip: req.ip }));
    // inject() connects from 127.0.0.1.
    const res = await app.inject({
      method: "GET",
      url: "/ip",
      headers: { "x-forwarded-for": "203.0.113.7" },
    });
    return res.json().ip as string;
  };

  it("believes X-Forwarded-For only from a proxy it trusts", async () => {
    expect(await clientIp()).toBe("127.0.0.1");
    expect(await clientIp(false)).toBe("127.0.0.1");
    expect(await clientIp("127.0.0.1")).toBe("203.0.113.7");
    expect(await clientIp("10.0.0.0/8,127.0.0.0/8")).toBe("203.0.113.7");
    expect(await clientIp("10.0.0.0/8")).toBe("127.0.0.1");
  });

  it("reads API_TRUST_PROXY: off when unset, else proxy addresses, never everyone", () => {
    expect(trustProxyFrom(undefined)).toBe(false);
    expect(trustProxyFrom("")).toBe(false);
    expect(trustProxyFrom("  ")).toBe(false);
    expect(trustProxyFrom(" 10.0.0.0/8, 127.0.0.1 ,uniquelocal")).toBe(
      "10.0.0.0/8,127.0.0.1,uniquelocal",
    );
    expect(trustProxyFrom("fd00::/8")).toBe("fd00::/8");
    // A hop count is refused too: Fastify ignores it for req.ip (it cannot check the peer).
    for (const bad of ["true", "*", "1", "0.0.0.0/0", "::/0", "proxy.internal", "10.0.0.0/33"]) {
      expect(() => trustProxyFrom(bad), bad).toThrow(/API_TRUST_PROXY/);
    }
  });
});

describe("admin: reconciliation review", { timeout: 15_000 }, () => {
  const TOKEN = "t".repeat(40);
  const auth = { authorization: `Bearer ${TOKEN}` };
  const AT = new Date("2026-12-03T09:00:00.000Z");
  // Run ids are UUIDs, as the database makes them.
  const RUN = "5b1e0c9a-2f4d-4c1b-9a7e-3d2f1c0b9a01";
  const RUN_OK = "5b1e0c9a-2f4d-4c1b-9a7e-3d2f1c0b9a02";

  async function setup(adminToken: string | null = TOKEN) {
    const events = new MemoryRiskEventStore();
    const reviews = new MemoryReconciliationStore(events);
    const event = await events.open({
      rule: "reconciliation",
      subject: RUN,
      severity: "hard",
      value: "1 mismatch",
      threshold: "none",
      action: "pause, page; review required",
      openedAt: AT,
      details: {},
    });
    await reviews.save({
      id: RUN,
      startedAt: AT,
      finishedAt: AT,
      ok: false,
      checked: { locks: 1, pairs: 1, venues: 2 },
      mismatches: [
        { kind: "pool_reserve", subject: "CertaPool", field: "x", expected: "1", actual: "2" },
      ],
      riskEventId: event.id,
    });
    await reviews.save({
      id: RUN_OK,
      startedAt: AT,
      finishedAt: AT,
      ok: true,
      checked: { locks: 1, pairs: 1, venues: 2 },
      mismatches: [],
      riskEventId: null,
    });
    const app = buildApi({
      config,
      adapters: createAdapters(config),
      checks: up,
      reviews,
      ...(adminToken === null ? {} : { adminToken }),
      now: () => AT,
    });
    return { app, reviews, events };
  }

  it("queues an on-demand run, only with the token and when wired", async () => {
    const { app } = await setup();
    const off = await app.inject({
      method: "POST",
      url: "/admin/reconciliation/run",
      headers: auth,
    });
    expect(off.statusCode).toBe(503);
    const queued: string[] = [];
    const on = buildApi({
      config,
      adapters: createAdapters(config),
      checks: up,
      adminToken: TOKEN,
      requestReconciliation: async () => {
        queued.push("reconcile");
        return "42";
      },
    });
    const anon = await on.inject({ method: "POST", url: "/admin/reconciliation/run" });
    expect(anon.statusCode).toBe(401);
    const res = await on.inject({
      method: "POST",
      url: "/admin/reconciliation/run",
      headers: auth,
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ queued: true, job: "42" });
    expect(queued).toEqual(["reconcile"]);
  });

  it("refuses without the admin token, or when none is configured", async () => {
    const { app } = await setup();
    const none = await app.inject({ method: "GET", url: "/admin/reconciliation/unreviewed" });
    expect(none.statusCode).toBe(401);
    const wrong = await app.inject({
      method: "GET",
      url: "/admin/reconciliation/unreviewed",
      headers: { authorization: "Bearer nope" },
    });
    expect(wrong.statusCode).toBe(401);

    const off = (await setup(null)).app;
    const res = await off.inject({
      method: "GET",
      url: "/admin/reconciliation/unreviewed",
      headers: auth,
    });
    expect(res.statusCode).toBe(503);
  });

  it("lists runs that need review", async () => {
    const { app } = await setup();
    const res = await app.inject({
      method: "GET",
      url: "/admin/reconciliation/unreviewed",
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().runs.map((r: { id: string }) => r.id)).toEqual([RUN]);
  });

  it("reviews a run: closes its risk event, writes the audit log, leaves the pause to ADMIN", async () => {
    const { app, reviews, events } = await setup();
    const res = await app.inject({
      method: "POST",
      url: `/admin/reconciliation/${RUN}/review`,
      headers: auth,
      payload: { actor: "ops@certa", reason: "Indexer was behind; rerun clean." },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      run: { id: RUN, reviewedBy: "ops@certa", reviewedAt: AT.toISOString() },
      note: expect.stringContaining("unpause"),
    });
    expect(await events.openEvents()).toEqual([]);
    expect(reviews.audit).toEqual([
      expect.objectContaining({ actor: "ops@certa", action: "reconciliation.review" }),
    ]);

    const again = await app.inject({
      method: "POST",
      url: `/admin/reconciliation/${RUN}/review`,
      headers: auth,
      payload: { actor: "ops@certa", reason: "Indexer was behind; rerun clean." },
    });
    expect(again.statusCode).toBe(409);
  });

  it("validates the body and the run", async () => {
    const { app } = await setup();
    const post = (url: string, payload: object) =>
      app.inject({ method: "POST", url, headers: auth, payload });
    expect((await post(`/admin/reconciliation/${RUN}/review`, { actor: "a" })).statusCode).toBe(
      400,
    );
    expect(
      (await post(`/admin/reconciliation/${RUN}/review`, { actor: "a", reason: "short" }))
        .statusCode,
    ).toBe(400);
    const body = { actor: "ops@certa", reason: "A reason long enough." };
    // Not a UUID: no such run, never a 500 from Postgres refusing the id.
    const nope = await post("/admin/reconciliation/nope/review", body);
    expect(nope.statusCode).toBe(404);
    expect(nope.json()).toMatchObject({ error: "NOT_FOUND" });
    expect(
      (await post("/admin/reconciliation/5b1e0c9a-2f4d-4c1b-9a7e-3d2f1c0b9aff/review", body))
        .statusCode,
    ).toBe(404);
    expect((await post(`/admin/reconciliation/${RUN_OK}/review`, body)).statusCode).toBe(409);
  });
});
