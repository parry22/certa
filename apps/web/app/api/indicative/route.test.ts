import { afterEach, describe, expect, it, vi } from "vitest";
import { FALLBACK_LABEL } from "../../../lib/indicative";
import { GET } from "./route";

const url = (q: string) => new Request(`http://site.test/api/indicative?${q}`);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("GET /api/indicative", () => {
  it("falls back to the ECB spot, labelled, when no site key is configured", async () => {
    vi.stubEnv("CERTA_SITE_API_KEY", "");
    const res = await GET(url("amount=25000&tenorSeconds=2592000"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.source).toBe("ecb");
    expect(body.label).toBe(FALLBACK_LABEL);
    expect(body.fee).toBe("75000000"); // 0.30% of 25,000 USDC
    expect(body.deposit).toBe("1250000000"); // 5%
    expect(body.counterparty).toMatch(/ \(testnet\)$/);
    expect(typeof body.maturity).toBe("string");
  });

  it("uses /v1/rates with the server-side key and never returns the key", async () => {
    vi.stubEnv("CERTA_SITE_API_KEY", "sk_test_site");
    vi.stubEnv("CERTA_API_URL", "http://api.test");
    const calls: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (u: string, init: RequestInit) => {
      calls.push({ url: u, auth: new Headers(init.headers).get("authorization") });
      return Response.json({
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "10000000000",
        spot: "0.92",
        asOf: "2026-12-03T00:00:00Z",
        rates: [{ tenorSeconds: 604800, rate: "0.9", receiveAmount: "0", fee: "0", deposit: "0" }],
      });
    });
    const res = await GET(url("amount=10000&tenorSeconds=604800"));
    const body = await res.json();
    expect(body.source).toBe("api");
    expect(body.receiveAmount).toBe("9000000000");
    expect(calls[0]!.url).toContain("/v1/rates?pair=USDC%2FEURC&side=sell_base");
    expect(calls[0]!.auth).toBe("Bearer sk_test_site");
    expect(JSON.stringify(body)).not.toContain("sk_test_site");

    // Cached for 60 s per (bucket, tenor): a nearby amount makes no second call.
    await GET(url("amount=9000&tenorSeconds=604800"));
    expect(calls).toHaveLength(1);
  });

  it("falls back when the API is slow or failing", async () => {
    vi.stubEnv("CERTA_SITE_API_KEY", "sk_test_site");
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    const res = await GET(url("amount=40000&tenorSeconds=7776000"));
    expect((await res.json()).source).toBe("ecb");
  });

  it("rejects amounts over the per-lock maximum and bad tenors", async () => {
    expect((await GET(url("amount=100000.01&tenorSeconds=86400"))).status).toBe(400);
    expect((await GET(url("amount=100&tenorSeconds=60"))).status).toBe(400);
    expect((await GET(url("amount=-1&tenorSeconds=86400"))).status).toBe(400);
  });
});
