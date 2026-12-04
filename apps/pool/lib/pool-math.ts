/**
 * Exact pool arithmetic for the CertaPool ERC-4626 vault, mirroring the contract.
 *
 * Everything is bigint: USDC amounts in minor units (6 decimals), pool shares in their own
 * minor units (12 decimals: USDC's 6 plus the vault's 6-decimal virtual offset). No floats.
 */
import { divRound, type RoundingMode } from "@certa/money";

/** CertaPool `_decimalsOffset()`: ERC-4626 adds 10^6 virtual shares and 1 virtual asset. */
export const DECIMALS_OFFSET = 6;
export const USDC_DECIMALS = 6;
export const SHARE_DECIMALS = USDC_DECIMALS + DECIMALS_OFFSET;
const VIRTUAL_SHARES = 10n ** BigInt(DECIMALS_OFFSET);
const VIRTUAL_ASSETS = 1n;
const BPS = 10_000n;

export interface PoolTotals {
  /** CertaPool.totalAssets(), USDC minor units. */
  totalAssets: bigint;
  /** CertaPool.totalSupply(), share minor units. */
  totalSupply: bigint;
}

/** ERC-4626 `convertToAssets` as OpenZeppelin computes it (rounds down by default). */
export function sharesToAssets(
  shares: bigint,
  t: PoolTotals,
  mode: RoundingMode = "floor",
): bigint {
  return divRound(shares * (t.totalAssets + VIRTUAL_ASSETS), t.totalSupply + VIRTUAL_SHARES, mode);
}

/** ERC-4626 `convertToShares` (floor for previewDeposit, ceil for previewWithdraw). */
export function assetsToShares(
  assets: bigint,
  t: PoolTotals,
  mode: RoundingMode = "floor",
): bigint {
  return divRound(assets * (t.totalSupply + VIRTUAL_SHARES), t.totalAssets + VIRTUAL_ASSETS, mode);
}

/** Decimals of the fixed-point share price returned by `sharePrice`. */
export const PRICE_DECIMALS = 18;

/**
 * USDC per whole share (10^12 share minor units), as an 18-decimal fixed-point integer,
 * rounded down. A fresh pool starts at about 1.000000.
 */
export function sharePrice(t: PoolTotals): bigint {
  const num =
    (t.totalAssets + VIRTUAL_ASSETS) *
    10n ** BigInt(SHARE_DECIMALS) *
    10n ** BigInt(PRICE_DECIMALS - USDC_DECIMALS);
  return num / (t.totalSupply + VIRTUAL_SHARES);
}

/** Reserved / total, in basis points, rounded down (CertaPool.utilisationBps). */
export function utilisationBps(reserved: bigint, total: bigint): bigint {
  return total === 0n ? 0n : (reserved * BPS) / total;
}

/** Total assets minus reserved, never negative (CertaPool.freeAssets). */
export function freeAssets(total: bigint, reserved: bigint): bigint {
  return total > reserved ? total - reserved : 0n;
}

/**
 * Most USDC that can leave without utilisation going above `capBps`
 * (CertaPool.claimableUnderCap): total − ceil(reserved × 10,000 / cap).
 */
export function claimableUnderCap(total: bigint, reserved: bigint, capBps: bigint): bigint {
  if (capBps <= 0n) return 0n;
  const minTotal = divRound(reserved * BPS, capBps, "ceil");
  return total > minTotal ? total - minTotal : 0n;
}

/** What a claim of every share of a request pays: the lower of its value now and at request. */
export function requestPayout(previewRedeemNow: bigint, assetsAtRequest: bigint): bigint {
  return previewRedeemNow < assetsAtRequest ? previewRedeemNow : assetsAtRequest;
}

/** An open withdrawal request as CertaPool stores it (`requests(id)`). */
export interface PoolRequest {
  shares: bigint;
  assetsAtRequest: bigint;
}

/**
 * What `CertaPool.claim(id, shares)` pays, exactly as the contract computes it:
 * min(previewRedeem(shares), floor(assetsAtRequest × shares / requestShares)).
 */
export function claimPayout(shares: bigint, r: PoolRequest, t: PoolTotals): bigint {
  if (shares <= 0n || r.shares <= 0n) return 0n;
  const cap = (r.assetsAtRequest * shares) / r.shares;
  return requestPayout(sharesToAssets(shares, t, "floor"), cap);
}

/**
 * Shares `CertaPool.cancelWithdrawal` hands back. When the queued shares gained value, the
 * contract returns only enough of them to be worth the value at request and burns the rest
 * (v1.2): b = floor(v × (S + 10^6 − s) / (A + 1 − v)). Otherwise every share comes back.
 * `t` must include the queued shares in totalSupply, as the chain does.
 */
export function cancelReturnShares(r: PoolRequest, t: PoolTotals): bigint {
  if (sharesToAssets(r.shares, t, "floor") <= r.assetsAtRequest) return r.shares;
  const others = t.totalSupply + VIRTUAL_SHARES - r.shares;
  const a = t.totalAssets + VIRTUAL_ASSETS;
  return (r.assetsAtRequest * others) / (a - r.assetsAtRequest);
}

/**
 * USDC (minor units) kept back by "Max" and refused by the deposit check: Arc charges gas in
 * USDC from the same balance the ERC-20 shows, and a deposit takes two transactions (approve,
 * then deposit). 0.10 USDC covers both at many times today's fees.
 */
export const GAS_RESERVE_USDC_MINOR = 100_000n;

/** The most a wallet holding `balance` can deposit and still pay gas for approve and deposit. */
export function depositableBalance(balance: bigint, reserve = GAS_RESERVE_USDC_MINOR): bigint {
  return balance > reserve ? balance - reserve : 0n;
}

/**
 * The most shares of a request that can be claimed when only `available` USDC may leave.
 * `payoutAll` is what claiming all `requestShares` pays. Uses payoutAll + 1 so the floors in
 * the contract can never push the partial payout above `available`.
 */
export function maxClaimableShares(
  requestShares: bigint,
  payoutAll: bigint,
  available: bigint,
): bigint {
  if (requestShares <= 0n || available <= 0n) return 0n;
  if (payoutAll <= available) return requestShares;
  const s = (requestShares * available) / (payoutAll + 1n);
  return s > requestShares ? requestShares : s;
}

/** When a withdrawal request can be claimed, relative to `nowSeconds`. */
export function claimState(
  claimableAt: bigint,
  nowSeconds: bigint,
): { ready: boolean; secondsLeft: bigint } {
  const left = claimableAt - nowSeconds;
  return left <= 0n ? { ready: true, secondsLeft: 0n } : { ready: false, secondsLeft: left };
}

/** The date a request made now becomes claimable: now + notice. */
export function claimableAtFor(nowSeconds: bigint, noticeSeconds: bigint): bigint {
  return nowSeconds + noticeSeconds;
}

/** "7 days", "2 days 3 hours", "45 minutes", "under a minute". */
export function formatDuration(seconds: bigint): string {
  if (seconds < 60n) return seconds <= 0n ? "none" : "under a minute";
  const days = seconds / 86_400n;
  const hours = (seconds % 86_400n) / 3_600n;
  const minutes = (seconds % 3_600n) / 60n;
  const part = (n: bigint, unit: string) => `${n} ${unit}${n === 1n ? "" : "s"}`;
  const parts: string[] = [];
  if (days > 0n) parts.push(part(days, "day"));
  if (hours > 0n) parts.push(part(hours, "hour"));
  if (days === 0n && minutes > 0n) parts.push(part(minutes, "minute"));
  return parts.join(" ");
}

/** Basis points as a percentage with up to two decimals: 6000 → "60%", 1234 → "12.34%". */
export function formatBps(bps: bigint): string {
  const sign = bps < 0n ? "-" : "";
  const abs = bps < 0n ? -bps : bps;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0").replace(/0+$/, "");
  return `${sign}${whole}${frac ? `.${frac}` : ""}%`;
}

/**
 * A fixed-point integer as a decimal string with thousands separators, rounded down to at
 * most `maxDecimals` places, trailing zeros dropped down to `minDecimals`.
 */
export function formatFixed(
  value: bigint,
  decimals: number,
  maxDecimals: number,
  minDecimals = 0,
): string {
  const sign = value < 0n ? "-" : "";
  const abs = value < 0n ? -value : value;
  const shown = Math.min(maxDecimals, decimals);
  const scaled = abs / 10n ** BigInt(decimals - shown);
  const unit = 10n ** BigInt(shown);
  const whole = (scaled / unit).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let frac = shown === 0 ? "" : (scaled % unit).toString().padStart(shown, "0");
  while (frac.length > minDecimals && frac.endsWith("0")) frac = frac.slice(0, -1);
  return `${sign}${whole}${frac ? `.${frac}` : ""}`;
}

/**
 * Fee caps for Arc: its mempool drops transactions with maxFeePerGas under the configured
 * floor (20 gwei), so raise the estimate to it; the priority fee never exceeds the max fee.
 */
export function feesWithFloor(
  estimate: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint },
  floorWei: bigint,
): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } {
  const maxFeePerGas = estimate.maxFeePerGas > floorWei ? estimate.maxFeePerGas : floorWei;
  const maxPriorityFeePerGas =
    estimate.maxPriorityFeePerGas > maxFeePerGas ? maxFeePerGas : estimate.maxPriorityFeePerGas;
  return { maxFeePerGas, maxPriorityFeePerGas };
}

/** Shares to request for a USDC amount: enough to be worth it (ceil), capped at the balance. */
export function sharesForWithdrawal(assets: bigint, shareBalance: bigint, t: PoolTotals): bigint {
  const s = assetsToShares(assets, t, "ceil");
  return s > shareBalance ? shareBalance : s;
}
