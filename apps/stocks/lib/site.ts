/** The site's public origin: NEXT_PUBLIC_SITE_URL, else the request's own origin. */
export function siteOrigin(req?: Request): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/$/, "");
  if (configured) return configured;
  return req ? new URL(req.url).origin : "https://certa-stocks.vercel.app";
}

export const APP_NAME = "Certa Stock Locks";
export const APP_TAGLINE = "Lock a stock's price for a date";
export const APP_DESCRIPTION =
  "Lock the price of a US stock for a future date: forwards, earnings locks and zero-cost collars, cash-settled in USDC on Base against Chainlink's B20 NAV feeds. Testnet demo. Not available to US persons.";
