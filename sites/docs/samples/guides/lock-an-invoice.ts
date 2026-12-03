// Lock the rate for an invoice: register the customer, quote for the due date, lock with the
// customer's own wallet. The guide shows the regions of this file;
// `pnpm --filter @certa/docs-site typecheck` checks it against @certa-fx/sdk. To run it, replace
// `wallet` with your wallet library (viem, ethers…), save as invoice.mts, then:
// CERTA_API_URL=https://… CERTA_API_KEY=sk_test_… npx tsx invoice.mts
import { Certa } from "@certa-fx/sdk";

const certa = new Certa({
  apiKey: process.env.CERTA_API_KEY!,
  baseUrl: process.env.CERTA_API_URL!,
});

/** Your wallet code: the customer's wallet, which signs and sends each transaction. */
declare const wallet: {
  sendTransaction(tx: { to: string; data: string; value: bigint }): Promise<unknown>;
};

// #region customer
const customer = await certa.customers.create({
  name: "Acme GmbH",
  country: "DE",
  wallets: ["0xCustomerWallet…"],
});
await certa.customers.startKyb(customer.id, { company: "Acme GmbH", country: "DE" });
// #endregion

await certa.customers.waitForKyb(customer.id);

// #region quote
// prettier-ignore
const quote = await certa.quotes.create({
  pair: "USDC/EURC",
  side: "sell_base",                 // the customer delivers USDC, receives EURC
  usdcNotional: "9500000000",        // 9,500 USDC in minor units
  maturity: "2027-01-04T09:00:00Z",  // the invoice due date
  customerId: customer.id,
});
// Show quote.receiveAmount, quote.fee and quote.deposit to the customer now:
// the quote is firm for 30 seconds.
// #endregion

// #region lock
const lock = await certa.locks.create({ quoteId: quote.id, execution: "unsigned" });
for (const tx of lock.transactions) {
  // Send each with the customer's wallet, in order: approve, then createLock.
  await wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value) });
}
const active = await certa.locks.waitFor(lock.id, ["active", "expired"]);
// #endregion

console.log(`Lock ${active.id} is ${active.status}.`);
