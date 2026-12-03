import { loadConfig, productName, type CertaConfig } from "@certa/config";

/**
 * The lock terms the site shows next to every rate, read from @certa/config so a page never
 * states a fee, deposit or limit the platform does not apply. Server-only: pages pass the
 * result to client components as props (plain strings and numbers).
 */
export interface SiteTerms {
  /** Upfront fee in basis points of the USDC notional. */
  feeBps: number;
  /** Escrow deposit in basis points of the USDC notional. */
  depositBps: number;
  /** Largest USDC notional per lock, in minor units (6 decimals), as a decimal string. */
  maxPerLockUsdcMinor: string;
  minTenorSeconds: number;
  maxTenorSeconds: number;
  /** Who the customer faces on a lock: "<product> (testnet)". */
  counterparty: string;
}

let cached: CertaConfig | undefined;

function config(): CertaConfig {
  if (cached) return cached;
  // The site reads only fees, deposit, limits and tenors. The schema also requires the
  // services' database and Redis URLs, which the site never has or uses: placeholders.
  const unused = {
    DATABASE_URL: "postgresql://unused.invalid/site",
    REDIS_URL: "redis://unused.invalid:6379",
  };
  try {
    cached = loadConfig({ ...unused, ...process.env }, { localDeploymentsFile: null });
  } catch {
    // A half-configured environment must not take the site down: use the local defaults.
    cached = loadConfig(unused, { localDeploymentsFile: null });
  }
  return cached;
}

export function siteTerms(): SiteTerms {
  const c = config();
  return {
    feeBps: c.fees.defaultBps,
    depositBps: c.pricing.model.depositBps,
    maxPerLockUsdcMinor: c.risk.maxPerLockUsdcMinor.toString(),
    minTenorSeconds: c.pricing.minTenorSeconds,
    maxTenorSeconds: c.pricing.maxTenorSeconds,
    counterparty: `${productName()} (testnet)`,
  };
}

/**
 * The pool's approved risk limits, from @certa/config (the same figures the risk worker
 * compares with the deployed contracts). USDC amounts in minor units as decimal strings.
 */
export interface SiteRiskLimits {
  maxPerLockUsdcMinor: string;
  maxPerCustomerUsdcMinor: string;
  maxNetPerPairUsdcMinor: string;
  maxPoolUtilisationBps: number;
  poolReserveBps: number;
  poolWithdrawNoticeDays: number;
}

export function siteRiskLimits(): SiteRiskLimits {
  const r = config().risk;
  return {
    maxPerLockUsdcMinor: r.maxPerLockUsdcMinor.toString(),
    maxPerCustomerUsdcMinor: r.maxPerCustomerUsdcMinor.toString(),
    maxNetPerPairUsdcMinor: r.maxNetPerPairUsdcMinor.toString(),
    maxPoolUtilisationBps: r.maxPoolUtilisationBps,
    poolReserveBps: r.poolReserveBps,
    poolWithdrawNoticeDays: r.poolWithdrawNoticeDays,
  };
}
