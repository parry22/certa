// Window locks: lock a rate now, use it in parts inside a window, settle the rest at maturity.
// The guide shows the regions of this file; `pnpm --filter @certa/docs-site typecheck` checks
// it against @weaveos/sdk. Save as window.mts (it uses top-level await), then run:
// WEAVEOS_API_URL=https://… WEAVEOS_API_KEY=sk_test_… WEAVEOS_CUSTOMER_ID=… npx tsx window.mts
import { WeaveOS, WeaveOSError } from "@weaveos/sdk";

const weaveos = new WeaveOS({
  apiKey: process.env.WEAVEOS_API_KEY!,
  baseUrl: process.env.WEAVEOS_API_URL!,
});
const customerId = process.env.WEAVEOS_CUSTOMER_ID!;

// #region quote
// 30 days, usable from day 20: the customer pays suppliers in parts over the last 10 days.
const day = 86_400_000;
const quote = await weaveos.quotes.create({
  pair: "USDC/EURC",
  side: "sell_base", // the customer delivers USDC, receives EURC
  usdcNotional: "30000000000", // 30,000 USDC in minor units
  tenorSeconds: 30 * 86_400,
  windowStart: new Date(Date.now() + 20 * day).toISOString(),
  customerId,
});
console.log(
  `${quote.usdcNotional} USDC for ${quote.receiveAmount} EURC at ${quote.rate}, usable from ` +
    `${quote.windowStart} until maturity ${quote.maturity}; fee ${quote.fee}, deposit ` +
    `${quote.deposit} (minor units); counterparty WeaveOS.`,
);
// #endregion

// #region lock
const lock = await weaveos.locks.create({ quoteId: quote.id, execution: "managed" });
await weaveos.locks.waitFor(lock.id, ["active"]);
// #endregion

// #region advance
await weaveos.sandbox.advance(lock.id, "window_start"); // the window opens now
// #endregion

// #region drawdown
// Use 12,000 USDC of the rate now. "managed" sends from the customer's sandbox wallet; in live
// mode use "unsigned" and send d.transactions (approve, then drawdown) from their wallet.
const d = await weaveos.locks.drawdown(lock.id, {
  usdcAmount: "12000000000",
  execution: "managed",
});
console.log(
  `Delivered ${d.deliverAmount}, received ${d.receiveAmount}, ` +
    `deposit back ${d.depositReleased}; ${d.remaining.usdcNotional} USDC left to settle`,
);
// #endregion

// #region refused
try {
  await weaveos.locks.drawdown(lock.id, { usdcAmount: "99000000000", execution: "managed" });
} catch (e) {
  // More than is left: INVALID_REQUEST, with what is left. Before the window or from
  // maturity: WRONG_STATE.
  if (!(e instanceof WeaveOSError && e.code === "INVALID_REQUEST")) throw e;
  console.log(e.message);
}
// #endregion

// #region list
const drawn = await weaveos.locks.get(lock.id);
console.log(`${drawn.window?.drawdowns} drawdowns, ${drawn.window?.drawnUsdc} USDC drawn`);
for (const row of (await weaveos.locks.drawdowns(lock.id)).data) {
  console.log(`#${row.seq} ${row.usdcAmount} USDC at ${row.at}, tx ${row.txHash}`);
}
// #endregion

// #region settle
await weaveos.sandbox.advance(lock.id, "maturity"); // in the sandbox: maturity now
await weaveos.locks.settle(lock.id, { execution: "managed" }); // the rest, at the locked rate
// #endregion
