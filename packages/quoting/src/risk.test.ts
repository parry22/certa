import { describe, expect, it } from "vitest";
import { createPublicClient } from "viem";
import { breach, poolCapacity, readTransport } from "./risk.js";

const chain = { id: 5042002, name: "Arc testnet", minMaxFeePerGasWei: "20000000000" };

describe("pool utilisation", () => {
  it("gives the largest notional the pool can still back", () => {
    // The hosted pool on 2026-12-05: 40.33 USDC, 2.41 reserved, a 60% cap, 10% reserved per lock.
    expect(poolCapacity(40_333_854n, 2_410_128n, 6000n, 1000n)).toBe(217_901_840n);
    expect(poolCapacity(100n, 60n, 6000n, 1000n)).toBe(0n);
    expect(poolCapacity(100n, 70n, 6000n, 1000n)).toBe(0n);
  });

  it("names that amount instead of only asking for a smaller one", () => {
    expect(breach("POOL_UTILISATION", 0n, 6000n, 217_901_840n).message).toBe(
      "The pool can back up to $217 right now. Lock that amount or less.",
    );
    expect(breach("POOL_UTILISATION", 0n, 6000n, 0n).message).toBe(
      "The pool backing locks is full right now. Try again once open locks settle.",
    );
    expect(breach("POOL_UTILISATION").message).toMatch(/utilisation limit/);
  });
});

describe("readTransport", () => {
  it("is the configured RPC alone when there are no fallbacks", () => {
    const t = readTransport({ ...chain, rpcUrl: "https://rpc.example" });
    expect(createPublicClient({ transport: t }).transport.type).toBe("http");
  });

  it("falls back across the configured RPC, then each fallback, in order", () => {
    const t = readTransport({
      ...chain,
      rpcUrl: "https://rpc.example",
      rpcFallbackUrls: ["https://a.example", "https://b.example"],
    });
    const client = createPublicClient({ transport: t });
    expect(client.transport.type).toBe("fallback");
    const urls = (client.transport.transports as { value?: { url?: string } }[]).map(
      (x) => x.value?.url,
    );
    expect(urls).toEqual(["https://rpc.example", "https://a.example", "https://b.example"]);
  });
});
