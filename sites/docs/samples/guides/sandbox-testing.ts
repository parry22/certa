// Test every outcome in the sandbox. The guide shows the regions of this file;
// `pnpm --filter @certa/docs-site typecheck` checks them against @certa-fx/sdk. The last region
// is refused with QUOTE_EXPIRED on purpose. Each region sits in a block that Prettier skips,
// so its comments stay aligned as the guide shows them.
import { Certa } from "@certa-fx/sdk";

const certa = new Certa({
  apiKey: process.env.CERTA_API_KEY!,
  baseUrl: process.env.CERTA_API_URL!,
});
const customerId = process.env.CERTA_CUSTOMER_ID!;
const lockId = process.env.CERTA_LOCK_ID!;
const quote = await certa.quotes.create({
  pair: "USDC/EURC",
  side: "sell_base",
  usdcNotional: "10000000",
  tenorSeconds: 3600,
  customerId,
});

// prettier-ignore
{
// #region faucet
await certa.sandbox.faucet({ customerId });  // test USDC once a day (5 in the hosted sandbox); { eurc: true } adds EURC
// #endregion
}

// prettier-ignore
{
// #region advance
await certa.sandbox.advance(lockId, "maturity");   // the lock can settle now
await certa.sandbox.advance(lockId, "grace_end");  // no delivery: the keeper defaults it
// #endregion
}

// prettier-ignore
{
// #region move-rate
await certa.sandbox.moveRate(-500, 600);  // -5% for 10 minutes, for your organisation only
// #endregion
}

// prettier-ignore
{
// #region expire-quote
await certa.sandbox.expireQuote(quote.id);
await certa.locks.create({ quoteId: quote.id });  // refused: QUOTE_EXPIRED
// #endregion
}
