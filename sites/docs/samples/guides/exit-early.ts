// Exit a lock early: compare it with the market, price the cancellation, then cancel.
// The guide shows the regions of this file; `pnpm --filter @certa/docs-site typecheck` checks
// it against @weaveos/sdk. To run it, write sendFromCustomerWallet with your wallet library (or,
// in the sandbox, cancel with execution: "managed" instead), save as exit.mts, then:
// WEAVEOS_API_URL=https://… WEAVEOS_API_KEY=sk_test_… WEAVEOS_LOCK_ID=… npx tsx exit.mts
import { WeaveOS, WeaveOSError, type Cancellation } from "@weaveos/sdk";

const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!,
  baseUrl: process.env.WEAVEOS_API_URL!,
});
const lockId = process.env.WEAVEOS_LOCK_ID!;

/** Your wallet code: send each transaction from the customer's wallet, in order. */
declare function sendFromCustomerWallet(txs: Cancellation["transactions"]): Promise<void>;

// #region preview
const lock = await weaveos.locks.get(lockId);
// Any market rate you trust, EURC per USDC. Here, the spot that comes with indicative rates.
const { spot } = await weaveos.rates.get({
  pair: lock.pair,
  side: lock.side,
  usdcNotional: lock.usdcNotional,
  tenorSeconds: 3600,
});
const preview = await weaveos.locks.preview(lock.id, spot);
console.log(
  `Locked at ${preview.lockedRate} until ${lock.maturity}: ${preview.receiveAmount} EURC ` +
    `(fee ${lock.fee} paid, deposit ${lock.deposit} held, counterparty WeaveOS). ` +
    `At ${preview.marketRate} the same USDC buys ${preview.valueAtMarket}: ` +
    `the lock is ${preview.gainVsMarket} EURC minor units better.`,
);
// #endregion

// #region price
const price = await weaveos.locks.cancel(lock.id, { previewOnly: true });
const extraDue = BigInt(price.extraDue ?? "0");
console.log(
  `Cancelling now costs ${price.cost} USDC minor units: ` +
    `${BigInt(price.cost) - extraDue} from the deposit, ${extraDue} from the customer's wallet. ` +
    `${price.refund} of the deposit comes back. Price firm until ${price.expiresAt}.`,
);
// #endregion

// #region cancel
// The customer agreed. Each call signs a new price, so check it again before sending.
try {
  const final = await weaveos.locks.cancel(lock.id, { execution: "unsigned" });
  if (BigInt(final.cost) > BigInt(price.cost)) {
    console.log(`The price moved to ${final.cost}: ask the customer again.`);
  } else {
    // An approve first if extraDue > 0, then cancelLock, all before final.expiresAt.
    await sendFromCustomerWallet(final.transactions);
    const closed = await weaveos.locks.waitFor(lock.id, ["cancelled"]);
    console.log(`Lock ${closed.id} is ${closed.status}.`);
  }
} catch (e) {
  // WRONG_STATE: the lock is no longer active, or it reached maturity and settles instead.
  if (!(e instanceof WeaveOSError && e.code === "WRONG_STATE")) throw e;
  console.log(e.message);
}
// #endregion
