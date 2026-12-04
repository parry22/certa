import { describe, expect, it, vi } from "vitest";
import { PriceUnavailableError, fetchHermesUpdate } from "./prices";

const ID = "0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36" as const;

describe("fetchHermesUpdate", () => {
  it("sends the key as a bearer token and returns 0x-prefixed update data", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ binary: { encoding: "hex", data: ["504e4155"] } })),
    );
    const out = await fetchHermesUpdate([ID], "k3y", fetchImpl, "https://hermes.test");
    expect(out).toEqual(["0x504e4155"]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://hermes.test/v2/updates/price/latest?ids[]=${ID}&encoding=hex`);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k3y");
  });

  it("explains a missing or refused key instead of failing obscurely", async () => {
    await expect(fetchHermesUpdate([ID], undefined)).rejects.toThrow(/no Pyth Hermes API key/);
    const refused = vi.fn(async () => new Response("unauthorized", { status: 401 }));
    await expect(fetchHermesUpdate([ID], "bad", refused, "https://h")).rejects.toThrow(
      PriceUnavailableError,
    );
    const empty = vi.fn(async () => new Response(JSON.stringify({ binary: { data: [] } })));
    await expect(fetchHermesUpdate([ID], "k", empty, "https://h")).rejects.toThrow(/no price/);
  });
});
