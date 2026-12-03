import { formatMoney, fromMinorString } from "@certa/money";
import { bpsPercent } from "./indicative";
import type { SiteRiskLimits } from "./terms";

function usdc(minor: string): string {
  return formatMoney(fromMinorString(minor, "USDC"), { display: "code" }).replace(".00 ", " ");
}

/** Rows of the pool's approved risk limits; pass `siteRiskLimits()` from a server page. */
export function riskLimitRows(l: SiteRiskLimits): { label: string; value: string }[] {
  return [
    { label: "Largest single lock", value: usdc(l.maxPerLockUsdcMinor) },
    { label: "Most per customer", value: usdc(l.maxPerCustomerUsdcMinor) },
    { label: "Net exposure per pair", value: usdc(l.maxNetPerPairUsdcMinor) },
    { label: "Utilisation cap", value: bpsPercent(l.maxPoolUtilisationBps) },
    { label: "Capital reserved per lock", value: `${bpsPercent(l.poolReserveBps)} of notional` },
    {
      label: "Withdrawal notice",
      value: `${l.poolWithdrawNoticeDays} day${l.poolWithdrawNoticeDays === 1 ? "" : "s"}`,
    },
  ];
}
