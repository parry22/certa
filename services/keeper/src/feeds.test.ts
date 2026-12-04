import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { FEED_PUSH_MAX_AGE_S, pushFeeds, rateToE8, type FeedChain, type Log } from "./jobs.js";

// Decision 2026-12-03: in the sandbox, the keeper pushes the mock price to the on-chain
// stand-in feeds so OracleAdapter stays fresh and agrees with the quotes the API signs.
const WAD = 10n ** 18n;
const NOW = 1_800_000_000;
const silent: Log = { info() {}, warn() {}, error() {} };

function fakeChain(feeds: Record<string, { answer: bigint; updatedAt: number }>) {
  const pushes: [string, bigint][] = [];
  const chain: FeedChain = {
    latest: async () => Object.entries(feeds).map(([feed, r]) => ({ feed, ...r })),
    push: async (feed, answer) => {
      pushes.push([feed, answer]);
      return "0x01" as Hex;
    },
    chainTime: async () => NOW,
  };
  return { chain, pushes };
}

describe("rateToE8", () => {
  it("converts a 1e18 rate to the feeds' 8 decimals, half up, without floats", () => {
    expect(rateToE8(918n * 10n ** 15n)).toBe(91_800_000n);
    expect(rateToE8(916_570_762_653_825_718n)).toBe(91_657_076n);
    expect(rateToE8(916_570_765_000_000_000n)).toBe(91_657_077n);
    expect(rateToE8(916_570_764_999_999_999n)).toBe(91_657_076n);
  });
});

describe("pushFeeds", () => {
  const spot = async () => (918n * WAD) / 1000n;

  it("leaves fresh feeds that agree with the mock price alone", async () => {
    const { chain, pushes } = fakeChain({
      primary: { answer: 91_800_000n, updatedAt: NOW - 60 },
      secondary: { answer: 91_800_000n, updatedAt: NOW - 60 },
    });
    expect(await pushFeeds(spot, chain, silent)).toEqual({ pushed: 0 });
    expect(pushes).toEqual([]);
  });

  it("pushes both feeds once either is near the on-chain staleness limit", async () => {
    const { chain, pushes } = fakeChain({
      primary: { answer: 91_800_000n, updatedAt: NOW - FEED_PUSH_MAX_AGE_S },
      secondary: { answer: 91_800_000n, updatedAt: NOW - 60 },
    });
    expect(await pushFeeds(spot, chain, silent)).toEqual({ pushed: 2 });
    expect(pushes).toEqual([
      ["primary", 91_800_000n],
      ["secondary", 91_800_000n],
    ]);
  });

  it("pushes when the mock price has moved 5 bps or more from the chain", async () => {
    // 0.918 * (1 - 5/10000) = 0.917541
    const { chain, pushes } = fakeChain({
      primary: { answer: 91_754_100n, updatedAt: NOW - 60 },
      secondary: { answer: 91_800_000n, updatedAt: NOW - 60 },
    });
    expect(await pushFeeds(spot, chain, silent)).toEqual({ pushed: 2 });
    expect(pushes.map(([, a]) => a)).toEqual([91_800_000n, 91_800_000n]);
  });

  it("pushes a 20% EUR shock from the simulated market in one pass, both feeds alike", async () => {
    // Decision 2026-12-04 (hedge demo): neither the keeper nor PushedPriceFeed limits a jump, so
    // a shock reaches the chain at the next pass. EUR 20% dearer: 0.918 / 1.2 = 0.765 EURC.
    const shocked = async () => (918n * WAD) / 1200n;
    const { chain, pushes } = fakeChain({
      primary: { answer: 91_800_000n, updatedAt: NOW - 60 },
      secondary: { answer: 91_800_000n, updatedAt: NOW - 60 },
    });
    expect(await pushFeeds(shocked, chain, silent)).toEqual({ pushed: 2 });
    expect(pushes).toEqual([
      ["primary", 76_500_000n],
      ["secondary", 76_500_000n],
    ]);
  });

  it("ignores a move under 5 bps", async () => {
    const { chain } = fakeChain({
      primary: { answer: 91_760_000n, updatedAt: NOW - 60 },
      secondary: { answer: 91_800_000n, updatedAt: NOW - 60 },
    });
    expect(await pushFeeds(spot, chain, silent)).toEqual({ pushed: 0 });
  });

  it("pushes a feed that holds no usable price", async () => {
    const { chain } = fakeChain({
      primary: { answer: 0n, updatedAt: 0 },
      secondary: { answer: 91_800_000n, updatedAt: NOW - 60 },
    });
    expect(await pushFeeds(spot, chain, silent)).toEqual({ pushed: 2 });
  });

  it("pushes a feed stamped after the chain's clock, which OracleAdapter rejects", async () => {
    const { chain } = fakeChain({
      primary: { answer: 91_800_000n, updatedAt: NOW + 600 },
      secondary: { answer: 91_800_000n, updatedAt: NOW - 60 },
    });
    expect(await pushFeeds(spot, chain, silent)).toEqual({ pushed: 2 });
  });

  it("refuses to push a price that rounds to zero", async () => {
    const { chain, pushes } = fakeChain({
      primary: { answer: 0n, updatedAt: 0 },
      secondary: { answer: 0n, updatedAt: 0 },
    });
    await expect(pushFeeds(async () => 1n, chain, silent)).rejects.toThrow(/not pushing/i);
    expect(pushes).toEqual([]);
  });
});
