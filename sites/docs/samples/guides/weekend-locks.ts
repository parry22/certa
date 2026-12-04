// Weekend and intraday locks: Friday's close to Monday's open, and a one-hour lock.
// The guide shows the regions of this file; `pnpm --filter @certa/docs-site typecheck` checks
// it against @weaveos/sdk. Save as weekend.mts (it uses top-level await), then run:
// WEAVEOS_API_URL=https://… WEAVEOS_API_KEY=sk_test_… WEAVEOS_CUSTOMER_ID=… npx tsx weekend.mts
import { WeaveOS, WeaveOSError, type Quote } from "@weaveos/sdk";

const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!,
  baseUrl: process.env.WEAVEOS_API_URL!,
});
const customerId = process.env.WEAVEOS_CUSTOMER_ID!;

// #region terms
// Show the rate only with the fee, deposit, date and counterparty beside it.
const terms = (q: Quote) =>
  `${q.usdcNotional} USDC for ${q.receiveAmount} EURC at ${q.rate} on ${q.maturity}; ` +
  `fee ${q.fee}, deposit ${q.deposit} (minor units); counterparty WeaveOS. ` +
  `Firm until ${q.expiresAt}.`;
// #endregion

// #region weekend
// From Friday's close (17:00 UTC) to Monday's open (08:00 UTC): 63 hours. Quoting on the
// Friday, you can send the date instead: maturity: "2026-12-07T08:00:00Z".
const weekend = await weaveos.quotes.create({
  pair: "USDC/EURC",
  side: "sell_base", // the customer delivers USDC, receives EURC
  usdcNotional: "50000000000", // 50,000 USDC in minor units
  tenorSeconds: 63 * 3600,
  customerId,
});
console.log(terms(weekend));
// #endregion

// #region intraday
// The shortest lock: one hour from now.
const intraday = await weaveos.quotes.create({
  pair: "USDC/EURC",
  side: "sell_base",
  usdcNotional: "10000000000", // 10,000 USDC
  tenorSeconds: 3600,
  customerId,
});
console.log(terms(intraday));
// #endregion

// #region too-short
try {
  await weaveos.quotes.create({
    pair: "USDC/EURC",
    side: "sell_base",
    usdcNotional: "10000000000",
    tenorSeconds: 30 * 60, // 30 minutes: under the minimum
    customerId,
  });
} catch (e) {
  if (!(e instanceof WeaveOSError && e.code === "TENOR_OUT_OF_RANGE")) throw e;
  console.log(e.message); // gives the allowed range
}
// #endregion

// #region lock
// Lock before the quote expires. "managed" signs with the customer's sandbox wallet; in live
// mode use "unsigned" and send lock.transactions from the customer's wallet.
const lock = await weaveos.locks.create({ quoteId: weekend.id, execution: "managed" });
const active = await weaveos.locks.waitFor(lock.id, ["active", "expired"]);
if (active.status === "expired") {
  console.log(
    "The lock's transactions did not land before the quote expired. Nothing was taken: quote again.",
  );
}
// #endregion
