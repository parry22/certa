/**
 * Metric 3, cancel and walk away, checked against LockManager and Settlement:
 *
 * Cancel (LockManager.cancelLock, priced by POST /v1/locks/{id}/cancel): the cost comes out of
 * the deposit first, escrow → pool; what the deposit does not cover is pulled from the customer
 * to the pool; the rest of the deposit goes back to the customer. LockCancelled carries the
 * signed cost and the refund.
 *
 * Walk away (Settlement.settleDefault, by the keeper once maturity + grace has passed and the
 * customer has not delivered): the whole deposit goes escrow → pool, nothing to the customer,
 * LockDefaulted carries it. The script makes the wallet unable to deliver for that one lock by
 * setting its Settlement allowance to zero, and restores it afterwards.
 *
 * Both: the API reports cancelled / defaulted, the lock.* event exists, and when the API has
 * GET /v1/sandbox/hedge, the lock's hedge is closed (skipped when the route is absent).
 *
 *   CERTA_API_KEY=sk_test_… METRICS_WALLET_PRIVATE_KEY=0x… pnpm --filter @certa/metrics cancel-default
 */
import type { Hex } from "viem";
import { Api, sleep } from "./lib/api.js";
import { ERC20_ABI, SETTLEMENT_ABI, Wallet, arc, eventsIn, moved } from "./lib/chain.js";
import { apiKey, apiUrl, bigintEnv, privateKey, runId } from "./lib/env.js";
import {
  advance,
  cancelledIn,
  ensureCustomer,
  hedgeFor,
  lockUnsigned,
  quote,
  waitForStatus,
  type Lock,
} from "./lib/flow.js";
import { cancelSplit, units } from "./lib/math.js";
import { Recorder } from "./lib/report.js";
import { guard, log as logger } from "./lib/run.js";

const log = logger("cancel-default");
const chain = arc();
const RUN = runId();
const cancel = new Recorder(
  "cancel",
  "Cancel (early exit)",
  RUN,
  "deposit split exactly as LockManager.cancelLock rules; lock cancelled; hedge closed",
  chain.tx,
);
const walkAway = new Recorder(
  "default",
  "Walk away (default)",
  RUN,
  "after maturity + grace the keeper defaults the lock and the whole deposit goes to the pool",
  chain.tx,
);

async function eventFor(api: Api, type: string, lockId: string) {
  for (let i = 0; i < 20; i++) {
    const page = await api.must<{ data: Array<{ type: string; data: { id?: string } }> }>(
      "events",
      "GET",
      `/v1/events?type=${type}&limit=100`,
    );
    if (page.data.some((e) => e.data.id === lockId)) return true;
    await sleep(3_000);
  }
  return false;
}

async function hedgeCheck(api: Api, rec: Recorder, lockId: string) {
  const h = await hedgeFor(api, lockId);
  if (!h) {
    rec.note("GET /v1/sandbox/hedge is not available on this API: the hedge check was skipped");
    return;
  }
  if (!h.found) rec.note("GET /v1/sandbox/hedge does not list this lock (pair-level book?)");
  else rec.check(h.closed === true, "the hedge read shows this lock's hedge still open");
  rec.figures["hedge closed"] = h.found ? String(h.closed) : "not listed";
}

await guard([cancel, walkAway], async (saved) => {
  const api = new Api(apiUrl(), apiKey(), log);
  const wallet = new Wallet(chain, privateKey("METRICS_WALLET_PRIVATE_KEY", "the customer wallet"));
  const notional = bigintEnv("CANCEL_NOTIONAL_MINOR", 1_000_000n);
  const customerId = await ensureCustomer(api, wallet.address, "WeaveOS metrics");
  await wallet.ensureAllowance(chain.addr.usdc, chain.addr.lockManager, notional, notional * 100n);

  const open = async (tag: string) => {
    const q = await quote(api, null, { customerId, side: "sell_base", usdcNotional: notional });
    if (!q.ok) throw new Error(`quote refused: ${q.error.code} ${q.error.message}`);
    return lockUnsigned(api, chain, wallet, q.quote.id, `${tag}-${RUN}`);
  };

  // ---- Cancel
  {
    const { lock, createTx } = await open("cancel");
    cancel.tx("createLock", createTx);
    const preview = await api.must<{ cost: string; refund: string; extraDue: string }>(
      "preview cancel",
      "POST",
      `/v1/locks/${lock.id}/cancel`,
      { previewOnly: true },
    );
    // Accept up to twice the previewed cost: the price is fresh at the real call.
    const body = await api.must<{
      cost: string;
      refund: string;
      extraDue: string;
      transactions: Array<{ to: Hex; data: Hex }>;
    }>("cancel", "POST", `/v1/locks/${lock.id}/cancel`, {
      maxCost: (BigInt(preview.cost) * 2n + 1n).toString(),
    });
    let receipt = null;
    for (const t of body.transactions) {
      const sent = await wallet.send(t.to, t.data);
      cancel.tx("cancel", sent.hash);
      receipt = sent.receipt;
    }
    if (!receipt) throw new Error("the cancel answer had no transactions");
    const onchainId = BigInt(lock.chain.lockId!);
    const ev = cancelledIn(chain, receipt, onchainId);
    const cost = BigInt(body.cost);
    const deposit = BigInt(lock.deposit);
    const want = cancelSplit(cost, deposit);
    cancel.check(!!ev, "no LockCancelled event for the lock");
    if (ev) {
      cancel.check(ev.args.cost === cost, `LockCancelled cost ${ev.args.cost}, signed ${cost}`);
      cancel.check(
        ev.args.refunded === want.refunded,
        `refunded ${ev.args.refunded}, rule says ${want.refunded}`,
      );
    }
    const toPool = moved(receipt, chain.addr.usdc, chain.addr.escrow, chain.addr.pool);
    const back = moved(receipt, chain.addr.usdc, chain.addr.escrow, wallet.address);
    const extra = moved(receipt, chain.addr.usdc, wallet.address, chain.addr.pool);
    cancel.check(
      toPool === want.fromDeposit,
      `escrow → pool ${toPool}, rule says ${want.fromDeposit}`,
    );
    cancel.check(back === want.refunded, `escrow → customer ${back}, rule says ${want.refunded}`);
    cancel.check(extra === want.extra, `customer → pool ${extra}, rule says ${want.extra}`);
    cancel.check(BigInt(body.refund) === want.refunded, `the API said refund ${body.refund}`);
    const l: Lock = await waitForStatus(api, lock.id, ["cancelled"], 120_000);
    cancel.check(await eventFor(api, "lock.cancelled", l.id), "no lock.cancelled event");
    await hedgeCheck(api, cancel, l.id);
    Object.assign(cancel.figures, {
      lock: l.id,
      deposit: units(deposit),
      "previewed cost": units(BigInt(preview.cost)),
      "signed cost": units(cost),
      "deposit → pool": units(toPool),
      "deposit → customer": units(back),
      "customer → pool beyond the deposit": units(extra),
    });
    cancel.save(
      `cost ${units(cost)} USDC of a ${units(deposit)} deposit: ${units(toPool)} to the pool, ${units(back)} back`,
    );
    saved.add(cancel.id);
  }

  // ---- Walk away
  {
    const { lock, createTx } = await open("default");
    walkAway.tx("createLock", createTx);
    // The wallet cannot deliver this lock: no allowance for Settlement, so the keeper's
    // simulated settle fails and, past the grace, it defaults the lock.
    const restore = await chain.client.readContract({
      address: chain.addr.usdc,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [wallet.address, chain.addr.settlement],
    });
    await wallet.approve(chain.addr.usdc, chain.addr.settlement, 0n);
    try {
      await advance(api, lock.id, "grace_end");
      const at = await chain.client.readContract({
        address: chain.addr.settlement,
        abi: SETTLEMENT_ABI,
        functionName: "defaultableAt",
        args: [BigInt(lock.chain.lockId!)],
      });
      walkAway.figures["defaultable at"] = new Date(Number(at) * 1000).toISOString();
      const l = await waitForStatus(api, lock.id, ["defaulted"], 420_000, 3_000);
      walkAway.tx("settleDefault (keeper)", l.chain.closeTx);
      const receipt = await chain.client.getTransactionReceipt({ hash: l.chain.closeTx as Hex });
      const deposit = BigInt(lock.deposit);
      const ev = eventsIn(receipt, SETTLEMENT_ABI, chain.addr.settlement).find(
        (e) => e.eventName === "LockDefaulted",
      );
      walkAway.check(!!ev, "no LockDefaulted event");
      if (ev) {
        walkAway.check(
          ev.args.depositSeized === deposit,
          `seized ${ev.args.depositSeized}, deposit ${deposit}`,
        );
      }
      const toPool = moved(receipt, chain.addr.usdc, chain.addr.escrow, chain.addr.pool);
      const back = moved(receipt, chain.addr.usdc, chain.addr.escrow, wallet.address);
      walkAway.check(toPool === deposit, `escrow → pool ${toPool}, deposit ${deposit}`);
      walkAway.check(back === 0n, `the customer got ${back} back`);
      walkAway.check(await eventFor(api, "lock.defaulted", l.id), "no lock.defaulted event");
      await hedgeCheck(api, walkAway, l.id);
      Object.assign(walkAway.figures, {
        lock: l.id,
        deposit: units(deposit),
        "deposit → pool": units(toPool),
        "deposit → customer": units(back),
      });
      walkAway.save(`defaulted by the keeper; the ${units(deposit)} USDC deposit went to the pool`);
      saved.add(walkAway.id);
    } finally {
      await wallet.approve(chain.addr.usdc, chain.addr.settlement, restore);
    }
  }
});
