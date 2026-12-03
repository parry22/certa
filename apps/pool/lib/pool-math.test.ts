import { describe, expect, it } from "vitest";
import {
  assetsToShares,
  claimState,
  claimableAtFor,
  claimableUnderCap,
  feesWithFloor,
  formatBps,
  formatDuration,
  formatFixed,
  freeAssets,
  maxClaimableShares,
  requestPayout,
  sharePrice,
  sharesForWithdrawal,
  sharesToAssets,
  utilisationBps,
  PRICE_DECIMALS,
} from "./pool-math";

// Arc testnet pool as read on 2026-12-03: $0.5015 of assets, 0.5 whole shares.
const TESTNET = { totalAssets: 501_500n, totalSupply: 500_000_000_000n };
const EMPTY = { totalAssets: 0n, totalSupply: 0n };

describe("ERC-4626 conversions with the 10^6 virtual offset", () => {
  it("prices an empty pool at one share per USDC", () => {
    expect(assetsToShares(1_000_000n, EMPTY)).toBe(1_000_000_000_000n);
    expect(sharePrice(EMPTY)).toBe(10n ** 18n);
  });

  it("matches the testnet pool", () => {
    // (501,500 + 1) × 10^30 / (5 × 10^11 + 10^6), rounded down.
    expect(sharePrice(TESTNET)).toBe(1_002_999_994_000_011_999n);
    expect(formatFixed(sharePrice(TESTNET), PRICE_DECIMALS, 6)).toBe("1.002999");
    expect(sharesToAssets(TESTNET.totalSupply, TESTNET)).toBe(501_499n);
  });

  it("rounds deposits down and withdrawals up, like the vault", () => {
    const t = { totalAssets: 3n, totalSupply: 2_000_000n };
    expect(assetsToShares(1n, t, "floor")).toBe(750_000n);
    expect(assetsToShares(1n, t, "ceil")).toBe(750_000n);
    expect(assetsToShares(2n, { totalAssets: 2n, totalSupply: 0n }, "floor")).toBe(666_666n);
    expect(assetsToShares(2n, { totalAssets: 2n, totalSupply: 0n }, "ceil")).toBe(666_667n);
  });

  it("caps a withdrawal's shares at the balance", () => {
    expect(sharesForWithdrawal(1_000_000n, 10n, TESTNET)).toBe(10n);
    expect(sharesForWithdrawal(100_000n, 10n ** 15n, TESTNET)).toBe(
      assetsToShares(100_000n, TESTNET, "ceil"),
    );
  });
});

describe("utilisation and the claim cap", () => {
  it("computes utilisation in bps, rounded down", () => {
    expect(utilisationBps(0n, 0n)).toBe(0n);
    expect(utilisationBps(1n, 3n)).toBe(3333n);
    expect(utilisationBps(600n, 1000n)).toBe(6000n);
  });

  it("never reports negative free assets", () => {
    expect(freeAssets(100n, 40n)).toBe(60n);
    expect(freeAssets(10n, 40n)).toBe(0n);
  });

  it("keeps utilisation within the cap after a claim", () => {
    // 1,000 total, 300 reserved, 60% cap: total must stay >= 500, so 500 can leave.
    expect(claimableUnderCap(1000n, 300n, 6000n)).toBe(500n);
    // ceil(301 × 10,000 / 6,000) = 502.
    expect(claimableUnderCap(1000n, 301n, 6000n)).toBe(498n);
    expect(claimableUnderCap(400n, 300n, 6000n)).toBe(0n);
    expect(claimableUnderCap(501_500n, 0n, 6000n)).toBe(501_500n);
  });
});

describe("claims", () => {
  it("pays the lower of the value now and at request", () => {
    expect(requestPayout(110n, 100n)).toBe(100n);
    expect(requestPayout(90n, 100n)).toBe(90n);
  });

  it("claims everything when enough is free", () => {
    expect(maxClaimableShares(1_000n, 500n, 500n)).toBe(1_000n);
  });

  it("claims part when only some USDC may leave, never more than available", () => {
    const shares = maxClaimableShares(1_000_000n, 1_000n, 400n);
    expect(shares).toBe(399_600n);
    // Paying pro rata (rounded down, as the vault does) stays within 400.
    expect((shares * 1_000n) / 1_000_000n).toBeLessThanOrEqual(400n);
    expect(maxClaimableShares(1_000n, 500n, 0n)).toBe(0n);
  });

  it("says when a request is ready", () => {
    expect(claimState(1_000n, 400n)).toEqual({ ready: false, secondsLeft: 600n });
    expect(claimState(1_000n, 1_000n)).toEqual({ ready: true, secondsLeft: 0n });
    expect(claimableAtFor(1_000n, 604_800n)).toBe(605_800n);
  });
});

describe("formatting", () => {
  it("formats durations", () => {
    expect(formatDuration(604_800n)).toBe("7 days");
    expect(formatDuration(86_400n + 3n * 3_600n)).toBe("1 day 3 hours");
    expect(formatDuration(45n * 60n)).toBe("45 minutes");
    expect(formatDuration(30n)).toBe("under a minute");
    expect(formatDuration(0n)).toBe("none");
  });

  it("formats basis points", () => {
    expect(formatBps(6000n)).toBe("60%");
    expect(formatBps(1234n)).toBe("12.34%");
    expect(formatBps(5n)).toBe("0.05%");
    expect(formatBps(1050n)).toBe("10.5%");
  });

  it("formats fixed-point values with separators, rounding down", () => {
    expect(formatFixed(1_234_567_891_234_567n, 12, 4)).toBe("1,234.5678");
    expect(formatFixed(500_000_000_000n, 12, 6)).toBe("0.5");
    expect(formatFixed(1_000_000n, 6, 2, 2)).toBe("1.00");
    expect(formatFixed(0n, 12, 6)).toBe("0");
  });

  it("raises gas fees to Arc's floor", () => {
    const floor = 20_000_000_000n;
    expect(feesWithFloor({ maxFeePerGas: 1n, maxPriorityFeePerGas: 1n }, floor)).toEqual({
      maxFeePerGas: floor,
      maxPriorityFeePerGas: 1n,
    });
    expect(
      feesWithFloor(
        { maxFeePerGas: 30n * 10n ** 9n, maxPriorityFeePerGas: 40n * 10n ** 9n },
        floor,
      ),
    ).toEqual({
      maxFeePerGas: 30n * 10n ** 9n,
      maxPriorityFeePerGas: 30n * 10n ** 9n,
    });
  });
});
