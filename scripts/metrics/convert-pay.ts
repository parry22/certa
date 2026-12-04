/**
 * Metric 2, convert and pay: a lock whose payout goes to a third party. The quote names a
 * `receiver`; Settlement pays the locked EURC to that address at maturity. Checked on the
 * chain: the recipient's EURC balance rises by exactly the locked amount, the Transfer is from
 * Settlement to the recipient in the settle transaction, and the customer's wallet gets none.
 *
 *   CERTA_API_KEY=sk_test_… METRICS_WALLET_PRIVATE_KEY=0x… \
 *   METRICS_RECIPIENT_ADDRESS=0x… pnpm --filter @certa/metrics convert-pay
 *
 * METRICS_RECIPIENT_ADDRESS: a wallet you control, so the test EURC can be used again. Unset, a
 * fresh random address is used and its EURC (under 1 EURC at the default size) stays there.
 * PAY_NOTIONAL_MINOR: the USDC sold (default 1 USDC).
 */
import { getAddress, type Address } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { Api } from "./lib/api.js";
import { Wallet, arc, moved } from "./lib/chain.js";
import { apiKey, apiUrl, bigintEnv, opt, privateKey, runId } from "./lib/env.js";
import {
  advance,
  checkSettled,
  ensureCustomer,
  lockUnsigned,
  quote,
  waitForStatus,
} from "./lib/flow.js";
import { units } from "./lib/math.js";
import { Recorder } from "./lib/report.js";
import { guard, log as logger } from "./lib/run.js";

const log = logger("convert-pay");
const chain = arc();
const rec = new Recorder(
  "convert-pay",
  "Convert & pay (third-party receiver)",
  runId(),
  "the recipient's wallet receives exactly the locked EURC at settlement",
  chain.tx,
);

await guard([rec], async () => {
  const api = new Api(apiUrl(), apiKey(), log);
  const wallet = new Wallet(
    chain,
    privateKey("METRICS_WALLET_PRIVATE_KEY", "the customer wallet that signs the lock"),
  );
  const given = opt("METRICS_RECIPIENT_ADDRESS");
  const recipient = (
    given ? getAddress(given) : privateKeyToAddress(generatePrivateKey())
  ) as Address;
  if (!given) rec.note(`no METRICS_RECIPIENT_ADDRESS: paid a fresh address, ${recipient}`);
  const notional = bigintEnv("PAY_NOTIONAL_MINOR", 1_000_000n);
  const customerId = await ensureCustomer(api, wallet.address, "WeaveOS metrics");
  await wallet.ensureAllowance(chain.addr.usdc, chain.addr.settlement, notional, notional * 100n);

  const q = await quote(api, null, {
    customerId,
    side: "sell_base",
    usdcNotional: notional,
    receiver: recipient,
  });
  if (!q.ok) throw new Error(`quote refused: ${q.error.code} ${q.error.message}`);
  const locked = await lockUnsigned(api, chain, wallet, q.quote.id, `convert-pay-${rec.runId}`);
  rec.tx("createLock", locked.createTx);
  rec.check(
    locked.lock.receiver.toLowerCase() === recipient.toLowerCase(),
    `the lock's receiver is ${locked.lock.receiver}, not the recipient`,
  );

  const before = await chain.balance(chain.addr.eurc, recipient);
  const walletBefore = await chain.balance(chain.addr.eurc, wallet.address);
  await advance(api, locked.lock.id, "maturity");
  const l = await waitForStatus(api, locked.lock.id, ["settled"], 420_000, 3_000);
  rec.tx("settle (keeper)", l.chain.closeTx);
  const check = await checkSettled(chain, l);
  for (const r of check.reasons) rec.fail(r);

  const after = await chain.balance(chain.addr.eurc, recipient);
  const receipt = await chain.client.getTransactionReceipt({
    hash: l.chain.closeTx as `0x${string}`,
  });
  const toRecipient = moved(receipt, chain.addr.eurc, chain.addr.settlement, recipient);
  const toWallet = moved(receipt, chain.addr.eurc, chain.addr.settlement, wallet.address);
  const locked$ = BigInt(l.receiveAmount);
  rec.check(
    toRecipient === locked$,
    `Settlement sent the recipient ${toRecipient}, locked ${locked$}`,
  );
  rec.check(
    after - before === locked$,
    `the recipient's balance rose ${after - before}, locked ${locked$}`,
  );
  rec.check(toWallet === 0n, `the customer's wallet was paid ${toWallet} EURC`);
  Object.assign(rec.figures, {
    lock: l.id,
    recipient,
    "USDC sold": units(BigInt(l.deliverAmount)),
    rate: l.rate,
    "EURC locked": units(locked$),
    "recipient EURC before": units(before),
    "recipient EURC after": units(after),
    "customer EURC before": units(walletBefore),
  });
  rec.save(
    `${units(locked$)} EURC landed in ${recipient.slice(0, 10)}… at rate ${l.rate} (${rec.failures.length} failures)`,
  );
});
