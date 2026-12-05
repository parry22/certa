import { afterEach, describe, expect, it, vi } from "vitest";

const url = (q: string) => new Request(`http://site.test/api/market?${q}`);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

// A fresh module per test: the route caches upstream answers in memory.
const load = async () => (await import("./route")).GET;

describe("GET /api/market", () => {
  it("returns Coinbase candles oldest first with the last trade appended", async () => {
    const newest = Math.floor(Date.now() / 1000) - 60;
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      calls.push(u);
      if (u.includes("/ticker")) {
        return Response.json({ price: "1.0811", time: new Date().toISOString() });
      }
      return Response.json([
        [newest, 1, 1, 1, 1.081, 1],
        [newest - 300, 1, 1, 1, 1.0805, 1],
      ]);
    });
    const res = await (await load())(url("range=24h"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.live).toBe(true);
    expect(body.source).toMatch(/Coinbase/);
    expect(body.points.map((p: { price: string }) => p.price)).toEqual([
      "1.0805",
      "1.081",
      "1.0811",
    ]);
    expect(calls.some((c) => c.includes("granularity=300"))).toBe(true);
    expect(res.headers.get("cache-control")).toMatch(/s-maxage=/);
  });

  it("falls back to ECB daily rates, not live, when Coinbase fails", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    const body = await (await (await load())(url("range=1h"))).json();
    expect(body.live).toBe(false);
    expect(body.source).toMatch(/ECB/);
    expect(body.points).toHaveLength(30);
  });

  it("answers the live tick on its own", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ price: "1.0809", time: "2026-12-05T03:19:09Z" }),
    );
    const body = await (await (await load())(url("live=1"))).json();
    expect(body.tick.price).toBe("1.0809");
  });

  it("rejects an unknown range", async () => {
    const res = await (await load())(url("range=5y"));
    expect(res.status).toBe(400);
  });
});
