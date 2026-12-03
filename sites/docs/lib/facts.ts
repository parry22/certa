/**
 * Product numbers for the docs, from the default config at build time, so a change there
 * shows here. The database and Redis URLs are placeholders: nothing connects to them.
 */
import { loadConfig } from "@certa/config";

const c = loadConfig({
  CERTA_ENV: "local",
  DATABASE_URL: "postgres://docs@localhost/unused",
  REDIS_URL: "redis://localhost",
});

const usd = (minor: string) => `$${(BigInt(minor) / 1_000_000n).toLocaleString("en-US")}`;
const pct = (bps: number) => `${bps / 100}%`;

export const FACTS = {
  quoteTtlSeconds: c.pricing.quoteTtlSeconds,
  minTenorHours: c.pricing.minTenorSeconds / 3600,
  maxTenorDays: c.pricing.maxTenorSeconds / 86_400,
  deposit: pct(c.pricing.model.depositBps),
  fee: pct(c.fees.defaultBps),
  maxPerLock: usd(c.risk.maxPerLockUsdcMinor),
  maxPerCustomer: usd(c.risk.maxPerCustomerUsdcMinor),
  quotesPerMinute: c.pricing.quotesPerMinutePerKey,
  /** Settlement's default grace, set in contracts/script/DeployCerta.s.sol. */
  graceHours: 48,
};
