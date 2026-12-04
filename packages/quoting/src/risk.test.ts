import { describe, expect, it } from "vitest";
import { createPublicClient } from "viem";
import { readTransport } from "./risk.js";

const chain = { id: 5042002, name: "Arc testnet", minMaxFeePerGasWei: "20000000000" };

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
