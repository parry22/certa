import { describe, expect, it } from "vitest";
import {
  GAS_RESERVE_USDC_MINOR,
  cancelReturnShares,
  claimPayout,
  depositableBalance,
  maxClaimableShares,
  sharesToAssets,
} from "./pool-math";

// CertaPool.claim and cancelWithdrawal, written out as the contract computes them
// (contracts/src/CertaPool.sol), to check the app's helpers against.
const VS = 10n ** 6n;
const previewRedeem = (s: bigint, A: bigint, S: bigint) => (s * (A + 1n)) / (S + VS);
const contractClaim = (s: bigint, rs: bigint, ra: bigint, A: bigint, S: bigint) => {
  const cap = (ra * s) / rs;
  const p = previewRedeem(s, A, S);
  return p < cap ? p : cap;
};

describe("claimPayout", () => {
  // 1,000 USDC pool, 1,000 whole shares; a request for 100 whole shares worth 100 USDC.
  const req = { shares: 100n * 10n ** 12n, assetsAtRequest: 100_000_000n };

  it("pays the value at request when the price has risen (queued shares earn nothing)", () => {
    const t = { totalAssets: 1_100_000_000n, totalSupply: 1_000n * 10n ** 12n };
    expect(claimPayout(req.shares, req, t)).toBe(100_000_000n);
  });

  it("pays today's value when the price has fallen (queued shares take losses)", () => {
    const t = { totalAssets: 900_000_000n, totalSupply: 1_000n * 10n ** 12n };
    expect(claimPayout(req.shares, req, t)).toBe(sharesToAssets(req.shares, t));
    expect(claimPayout(req.shares, req, t)).toBeLessThan(req.assetsAtRequest);
  });

  it("matches the contract for partial claims, to the minor unit", () => {
    const t = { totalAssets: 987_654_321n, totalSupply: 999_999_999_999_999n };
    for (const s of [1n, 3n, 333_333_333_333n, 77_777_777_777_777n, req.shares]) {
      expect(claimPayout(s, req, t)).toBe(
        contractClaim(s, req.shares, req.assetsAtRequest, t.totalAssets, t.totalSupply),
      );
    }
    expect(claimPayout(0n, req, t)).toBe(0n);
  });

  it("never offers a partial claim the cap would refuse", () => {
    const t = { totalAssets: 987_654_321n, totalSupply: 999_999_999_999_999n };
    const all = claimPayout(req.shares, req, t);
    for (const available of [1n, 12_345n, all / 3n, all - 1n]) {
      const s = maxClaimableShares(req.shares, all, available);
      expect(claimPayout(s, req, t)).toBeLessThanOrEqual(available);
    }
  });
});

describe("cancelReturnShares", () => {
  const req = { shares: 100n * 10n ** 12n, assetsAtRequest: 100_000_000n };

  it("returns every share when the price did not rise", () => {
    const t = { totalAssets: 900_000_000n, totalSupply: 1_000n * 10n ** 12n };
    expect(cancelReturnShares(req, t)).toBe(req.shares);
  });

  it("returns only shares worth the value at request when it rose, as the contract does", () => {
    const A = 1_100_000_000n;
    const S = 1_000n * 10n ** 12n;
    const back = cancelReturnShares(req, { totalAssets: A, totalSupply: S });
    // b = v * (S + 10^6 - s) / (A + 1 - v), floor (CertaPool.cancelWithdrawal).
    expect(back).toBe(
      (req.assetsAtRequest * (S + VS - req.shares)) / (A + 1n - req.assetsAtRequest),
    );
    expect(back).toBeLessThan(req.shares);
    // After burning the rest, what comes back is worth no more than the value at request.
    const supplyAfter = S - (req.shares - back);
    expect(previewRedeem(back, A, supplyAfter)).toBeLessThanOrEqual(req.assetsAtRequest);
  });
});

describe("depositableBalance", () => {
  it("keeps a gas reserve, since Arc charges gas from the same USDC balance", () => {
    expect(GAS_RESERVE_USDC_MINOR).toBe(100_000n);
    expect(depositableBalance(15_000_000n)).toBe(14_900_000n);
    expect(depositableBalance(100_000n)).toBe(0n);
    expect(depositableBalance(0n)).toBe(0n);
  });
});
