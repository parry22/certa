/**
 * The contracts' arithmetic, restated so a metric can check the chain to the minor unit, and
 * the statistics the reports use. Pure functions; tested in math.test.ts.
 */

export const WAD = 10n ** 18n;
const BPS = 10_000n;

/** "0.918" (the API's rate) as an 18-decimal integer, exactly. */
export function parseWad(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,18}))?$/.exec(s);
  if (!m) throw new Error(`Not a decimal rate: ${s}`);
  return BigInt(m[1]!) * WAD + BigInt((m[2] ?? "").padEnd(18, "0"));
}

/**
 * LockManager._checkEconomics: the amounts match the signed rate to within one minor unit.
 * rate = quote token (EURC) per base (USDC). sell_base delivers USDC; buy_base receives it.
 */
export function amountsMatchRate(
  side: "sell_base" | "buy_base",
  deliver: bigint,
  receive: bigint,
  rate: bigint,
): boolean {
  const [base, quote] = side === "sell_base" ? [deliver, receive] : [receive, deliver];
  const expected = (base * rate) / WAD;
  const diff = expected > quote ? expected - quote : quote - expected;
  return diff <= 1n;
}

/** LockManager.cancelLock: where the cost and the deposit go. */
export function cancelSplit(cost: bigint, deposit: bigint) {
  const fromDeposit = cost < deposit ? cost : deposit;
  return {
    /** Escrow to the pool. */
    fromDeposit,
    /** Escrow back to the customer. */
    refunded: deposit - fromDeposit,
    /** Pulled from the customer to the pool, beyond the deposit. */
    extra: cost > deposit ? cost - deposit : 0n,
  };
}

/**
 * The pool utilisation bound as RiskManager.checkNewLock applies it, for a lock of notional n:
 * refused when (reserved + floor(n * reserveBps / 1e4)) * 1e4 > totalAssets * capBps.
 * Returns the largest reserve and the largest notional that still pass, or null when even the
 * smallest lock is refused.
 */
export function utilisationBoundary(s: {
  totalAssets: bigint;
  reserved: bigint;
  capBps: bigint;
  reserveBps: bigint;
}): { maxReserve: bigint; maxNotional: bigint } | null {
  // (reserved + r) * BPS <= total * cap  <=>  r <= floor(total * cap / BPS) - reserved.
  const maxReserve = (s.totalAssets * s.capBps) / BPS - s.reserved;
  if (maxReserve < 1n) return null;
  // floor(n * rb / BPS) <= R  <=>  n * rb < (R + 1) * BPS  <=>  n <= ceil((R+1)*BPS / rb) - 1.
  const maxNotional = ((maxReserve + 1n) * BPS + s.reserveBps - 1n) / s.reserveBps - 1n;
  return { maxReserve, maxNotional };
}

/** The reserve LockManager takes for a notional. */
export const reserveOf = (notional: bigint, reserveBps: bigint) => (notional * reserveBps) / BPS;

/** Whether RiskManager refuses a lock of this reserve for utilisation. */
export const utilisationRefuses = (
  s: { totalAssets: bigint; reserved: bigint; capBps: bigint },
  reserve: bigint,
) => (s.reserved + reserve) * BPS > s.totalAssets * s.capBps;

/**
 * ERC-4626 with OpenZeppelin's virtual offset (CertaPool: `_decimalsOffset() = 6`), rounded down
 * as deposit, previewRedeem and the convert functions round.
 */
export function toShares(assets: bigint, totalAssets: bigint, totalSupply: bigint, offset = 6n) {
  return (assets * (totalSupply + 10n ** offset)) / (totalAssets + 1n);
}

export function toAssets(shares: bigint, totalAssets: bigint, totalSupply: bigint, offset = 6n) {
  return (shares * (totalAssets + 1n)) / (totalSupply + 10n ** offset);
}

/**
 * CertaPool.claim: the lower of the shares' value now and their pro-rata value at request.
 */
export function claimPayout(
  shares: bigint,
  requestShares: bigint,
  assetsAtRequest: bigint,
  previewRedeemNow: bigint,
): bigint {
  const cap = (assetsAtRequest * shares) / requestShares;
  return previewRedeemNow < cap ? previewRedeemNow : cap;
}

/** The p-th percentile (0–100) by nearest rank; NaN for no values. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export function summary(values: readonly number[]) {
  return {
    n: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: values.length ? Math.max(...values) : Number.NaN,
  };
}

/** "1.5" for 1_500_000 minor units (6 decimals). */
export function units(minor: bigint, decimals = 6): string {
  const neg = minor < 0n;
  const v = neg ? -minor : minor;
  const d = 10n ** BigInt(decimals);
  const frac = (v % d).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${v / d}${frac ? `.${frac}` : ""}`;
}
