// Test every outcome in the sandbox. The guide shows the regions of this file;
// `pnpm --filter @certa/docs-site typecheck` checks them against @weaveos/sdk. The last region
// is refused with QUOTE_EXPIRED on purpose. Each region sits in a block that Prettier skips,
// so its comments stay aligned as the guide shows them.
import { WeaveOS } from "@weaveos/sdk";

const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!,
  baseUrl: process.env.WEAVEOS_API_URL!,
});
const customerId = process.env.WEAVEOS_CUSTOMER_ID!;
const lockId = process.env.WEAVEOS_LOCK_ID!;
const quote = await weaveos.quotes.create({
  pair: "USDC/EURC",
  side: "sell_base",
  usdcNotional: "10000000",
  tenorSeconds: 3600,
  customerId,
});

// prettier-ignore
{
// #region faucet
await weaveos.sandbox.faucet({ customerId });  // test USDC once a day (5 in the hosted sandbox); { eurc: true } adds EURC
// #endregion
}

// prettier-ignore
{
// #region advance
await weaveos.sandbox.advance(lockId, "maturity");   // the lock can settle now
await weaveos.sandbox.advance(lockId, "grace_end");  // no delivery: the keeper defaults it
// #endregion
}

// prettier-ignore
{
// #region move-rate
await weaveos.sandbox.moveRate(-500, 600);  // -5% for 10 minutes, for your organisation only
// #endregion
}

// prettier-ignore
{
// #region expire-quote
await weaveos.sandbox.expireQuote(quote.id);
await weaveos.locks.create({ quoteId: quote.id });  // refused: QUOTE_EXPIRED
// #endregion
}
