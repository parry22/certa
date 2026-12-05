// Quickstart: from a sandbox key to a settled lock.
// Save as quickstart.mts (it uses top-level await), then run:
// WEAVEOS_API_URL=https://… WEAVEOS_API_KEY=sk_test_… npx tsx quickstart.mts
import { WeaveOS } from "@weaveos/sdk";

const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!,
  baseUrl: process.env.WEAVEOS_API_URL!,
});

// 1. A customer, with a test wallet WeaveOS holds for them (sandbox only).
const customer = await weaveos.customers.create({
  name: "Acme GmbH",
  country: "DE",
  managedWallet: true,
});
await weaveos.customers.startKyb(customer.id, { company: "Acme GmbH", country: "DE" });
await weaveos.customers.waitForKyb(customer.id); // about 5 seconds in the sandbox

// 2. Test USDC for the wallet, once a day. The grant depends on the deployment:
//    5 USDC in the hosted sandbox.
await weaveos.sandbox.faucet({ customerId: customer.id });

// 3. A quote: sell 3 USDC for EURC in one hour, at a guaranteed rate.
const quote = await weaveos.quotes.create({
  pair: "USDC/EURC",
  side: "sell_base",
  usdcNotional: "3000000", // 3 USDC, in minor units (6 decimals)
  tenorSeconds: 3600,
  customerId: customer.id,
});
console.log(`Rate ${quote.rate}: ${quote.receiveAmount} EURC minor units, fee ${quote.fee}`);

// 4. Lock it. "managed" signs with the customer's sandbox wallet.
const lock = await weaveos.locks.create({ quoteId: quote.id, execution: "managed" });
await weaveos.locks.waitFor(lock.id, ["active"]);

// 5. Skip the hour: time travel to maturity, then settle.
await weaveos.sandbox.advance(lock.id, "maturity");
await weaveos.locks.settle(lock.id, { execution: "managed" });

// 6. Listen for lock.settled (here by polling events; see "Handle webhooks safely").
const settled = await weaveos.events.waitFor(
  "lock.settled",
  (e) => (e.data as { id: string }).id === lock.id,
);
console.log(`Settled: ${settled.type} for lock ${lock.id}`);
