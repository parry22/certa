/**
 * Metric 1, quote → lock → hedge → settle: N locks (default 100) settled with no failure.
 * Also writes the lock confirmation timings (metric 6) and, with a webhook receiver, the
 * webhook delivery check (metric 7).
 *
 * One organisation (CERTA_API_KEY), one funded wallet (METRICS_WALLET_PRIVATE_KEY) that signs
 * its own transactions (`unsigned` execution). Locks of SOAK_NOTIONAL_MINOR (default 1 USDC)
 * alternate directions (sell USDC for EURC, then buy USDC with EURC), so the wallet and the
 * Settlement float get back roughly what they pay out and the same few USDC and EURC recycle.
 * Locks go in batches of SOAK_BATCH (default 10): quoted at SOAK_QUOTES_PER_MINUTE (default 25,
 * under the per-customer cap of 30), locked, then time-travelled to maturity; the keeper settles
 * them (the wallet has approved Settlement once) and each is checked on the chain: LockSettled
 * for the locked amount, exactly that amount to the receiver, the deposit back, no PayoutOwed.
 * In each batch the side whose payouts the float covers goes first, so the other side's payouts
 * are funded by its deliveries.
 *
 *   CERTA_API_URL=… CERTA_API_KEY=sk_test_… METRICS_WALLET_PRIVATE_KEY=0x… \
 *     pnpm --filter @certa/metrics soak
 *
 * Webhooks (optional): SOAK_WEBHOOK_PUBLIC_URL is a public https URL that reaches
 * SOAK_WEBHOOK_PORT (default 8787) on this machine (your own tunnel); the script registers it,
 * verifies every signature and checks the delivery log. SOAK_WEBHOOK_URL instead registers a
 * receiver you run elsewhere and checks the delivery log only. Neither set: the webhook metric
 * is skipped.
 */
import { encodeFunctionData, type Address } from "viem";
import { Api, Pacer } from "./lib/api.js";
import { SETTLEMENT_ABI, Wallet, arc } from "./lib/chain.js";
import { apiKey, apiUrl, bigintEnv, int, opt, privateKey, runId } from "./lib/env.js";
import {
  advance,
  checkSettled,
  ensureCustomer,
  floats,
  lockUnsigned,
  quote,
  waitForStatus,
  type Lock,
  type Side,
} from "./lib/flow.js";
import { summary, units } from "./lib/math.js";
import { Recorder } from "./lib/report.js";
import { guard, log as logger } from "./lib/run.js";
import { Receiver } from "./lib/webhooks.js";

const log = logger("soak");
const RUN = runId();
const chain = arc();
const lifecycle = new Recorder(
  "lifecycle",
  "Quote → lock → hedge → settle",
  RUN,
  "100+ test locks settled, 0 failures; each payout received on-chain at the locked rate",
  chain.tx,
);
const confirmation = new Recorder(
  "lock-confirmation",
  "Lock confirmation on Arc",
  RUN,
  "submit → receipt p95 under 2 s (API 'active' shown alongside)",
  chain.tx,
);
const hooks = new Recorder(
  "webhooks",
  "Webhooks delivered",
  RUN,
  "100% of lock.created and lock.settled events delivered",
  chain.tx,
);

interface Entry {
  i: number;
  side: Side;
  lock: Lock;
  advancedAt?: number;
}

await guard([lifecycle, confirmation, hooks], async (saved) => {
  const N = int("SOAK_LOCKS", 100);
  const notional = bigintEnv("SOAK_NOTIONAL_MINOR", 1_000_000n);
  const batchSize = Math.max(2, int("SOAK_BATCH", 10));
  const settleTimeout = int("SOAK_SETTLE_TIMEOUT_S", 420) * 1000;
  const api = new Api(apiUrl(), apiKey(), log);
  const wallet = new Wallet(
    chain,
    privateKey("METRICS_WALLET_PRIVATE_KEY", "the customer wallet that signs the locks"),
  );
  const pacer = new Pacer(int("SOAK_QUOTES_PER_MINUTE", 25));

  // What one batch can need at once: half the batch delivers USDC, half EURC (at most one EURC
  // per USDC at today's rates), and every lock's deposit and fee (under 10%) until it settles.
  const halfUp = BigInt(Math.ceil(batchSize / 2));
  const needUsdc = halfUp * notional + (BigInt(batchSize) * notional) / 10n + 500_000n;
  const needEurc = halfUp * notional;
  const [usdc0, eurc0] = await Promise.all([
    chain.balance(chain.addr.usdc, wallet.address),
    chain.balance(chain.addr.eurc, wallet.address),
  ]);
  lifecycle.figures["wallet"] = wallet.address;
  lifecycle.figures["wallet USDC before"] = units(usdc0);
  lifecycle.figures["wallet EURC before"] = units(eurc0);
  if (usdc0 < needUsdc || eurc0 < needEurc) {
    lifecycle.fail(
      `the wallet holds ${units(usdc0)} USDC and ${units(eurc0)} EURC; a batch of ${batchSize} at ${units(notional)} USDC needs about ${units(needUsdc)} USDC and ${units(needEurc)} EURC`,
    );
    throw new Error("wallet underfunded");
  }
  const customerId = await ensureCustomer(api, wallet.address, "WeaveOS metrics");
  log(`customer ${customerId}, wallet ${wallet.address}`);

  // One allowance each for the whole run: LockManager takes deposits and fees, Settlement the
  // deliveries. Settles are then the keeper's, with no transaction from the wallet.
  const runTotal = BigInt(N) * notional * 2n;
  for (const [token, spender] of [
    [chain.addr.usdc, chain.addr.lockManager],
    [chain.addr.usdc, chain.addr.settlement],
    [chain.addr.eurc, chain.addr.settlement],
  ] as const) {
    const sent = await wallet.ensureAllowance(token, spender, runTotal / 2n, runTotal);
    lifecycle.tx("approve", sent?.hash);
  }

  // Webhooks: a fresh endpoint for this run, so its delivery log is this run's.
  const publicUrl = opt("SOAK_WEBHOOK_PUBLIC_URL");
  const externalUrl = opt("SOAK_WEBHOOK_URL");
  const receiver = publicUrl ? new Receiver() : null;
  let endpointId: string | null = null;
  if (receiver) await receiver.start(int("SOAK_WEBHOOK_PORT", 8787));
  const hookUrl = publicUrl ?? externalUrl;
  if (hookUrl) {
    const ep = await api.must<{ id: string; secret: string }>(
      "create webhook endpoint",
      "POST",
      "/v1/webhooks",
      { url: hookUrl, events: ["lock.created", "lock.settled"], description: `metrics ${RUN}` },
    );
    endpointId = ep.id;
    if (receiver) receiver.secret = ep.secret;
  }

  const settled: Entry[] = [];
  const receiptMs: number[] = [];
  const activeMs: number[] = [];
  const settleMs: number[] = [];
  const quoteMs: number[] = [];
  let deferred = 0;
  let skippedApproves = 0;
  const t0 = Date.now();

  for (let start = 0; start < N; start += batchSize) {
    const entries: Entry[] = [];
    for (let i = start; i < Math.min(N, start + batchSize); i++) {
      const side: Side = i % 2 === 0 ? "sell_base" : "buy_base";
      const q = await quote(api, pacer, { customerId, side, usdcNotional: notional });
      quoteMs.push(q.ms);
      if (!q.ok) {
        lifecycle.fail(
          `lock ${i + 1} (${side}): quote refused ${q.status} ${q.error.code} ${JSON.stringify(q.error.detail ?? {})} ${q.error.message}`,
        );
        continue;
      }
      try {
        const l = await lockUnsigned(api, chain, wallet, q.quote.id, `soak-${RUN}-${i + 1}`);
        receiptMs.push(l.receiptMs);
        if (l.activeMs !== null) activeMs.push(l.activeMs);
        if (l.skippedApprove) skippedApproves++;
        confirmation.tx(`lock ${i + 1} createLock`, l.createTx);
        entries.push({ i, side, lock: l.lock });
        log(`lock ${i + 1}/${N} ${side} active (receipt ${Math.round(l.receiptMs)} ms)`);
      } catch (e) {
        lifecycle.fail(`lock ${i + 1} (${side}): ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // Settle: the side whose payouts the float already covers first.
    const f = await floats(chain);
    const sum = (side: Side) =>
      entries.filter((e) => e.side === side).reduce((s, e) => s + BigInt(e.lock.receiveAmount), 0n);
    const sellFirst = f.eurc >= sum("sell_base") || f.usdc < sum("buy_base");
    if (f.eurc < sum("sell_base") && f.usdc < sum("buy_base")) {
      lifecycle.note(
        `batch ${start / batchSize + 1}: the float (${units(f.usdc)} USDC, ${units(f.eurc)} EURC) covers neither side's payouts; some will be owed`,
      );
    }
    const order: Side[] = sellFirst ? ["sell_base", "buy_base"] : ["buy_base", "sell_base"];
    for (const side of order) {
      const group = entries.filter((e) => e.side === side);
      for (const e of group) {
        try {
          await advance(api, e.lock.id, "maturity");
          e.advancedAt = Date.now();
        } catch (err) {
          lifecycle.fail(`lock ${e.i + 1}: time travel failed: ${String(err)}`);
        }
      }
      await Promise.all(
        group
          .filter((e) => e.advancedAt)
          .map(async (e) => {
            try {
              const l = await waitForStatus(api, e.lock.id, ["settled"], settleTimeout, 3_000);
              settleMs.push(Date.now() - e.advancedAt!);
              const check = await checkSettled(chain, l);
              lifecycle.tx(`lock ${e.i + 1} settled`, l.chain.closeTx);
              if (check.deferred) deferred++;
              if (!check.ok)
                lifecycle.fail(`lock ${e.i + 1} (${l.id}): ${check.reasons.join("; ")}`);
              else settled.push({ ...e, lock: l });
            } catch (err) {
              lifecycle.fail(
                `lock ${e.i + 1} (${e.lock.id}): ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }),
      );
      log(`batch ${start / batchSize + 1}: ${side} settled (${settled.length} so far)`);
    }
  }

  // Anything Settlement owes this wallet (a short float) is claimed once it is funded.
  for (const token of [chain.addr.eurc, chain.addr.usdc]) {
    const owed = await chain.client.readContract({
      address: chain.addr.settlement,
      abi: SETTLEMENT_ABI,
      functionName: "claimable",
      args: [token, wallet.address],
    });
    if (owed > 0n && (await chain.balance(token, chain.addr.settlement)) >= owed) {
      const sent = await wallet.send(
        chain.addr.settlement,
        encodeFunctionData({
          abi: SETTLEMENT_ABI,
          functionName: "claim",
          args: [token as Address],
        }),
      );
      lifecycle.tx("claim owed payout", sent.hash);
      lifecycle.note(`claimed ${units(owed)} owed by Settlement (${token})`);
    } else if (owed > 0n) {
      lifecycle.note(`Settlement owes this wallet ${units(owed)} of ${token}; its float is short`);
    }
  }

  const [usdc1, eurc1] = await Promise.all([
    chain.balance(chain.addr.usdc, wallet.address),
    chain.balance(chain.addr.eurc, wallet.address),
  ]);
  const settle = summary(settleMs);
  const q = summary(quoteMs);
  Object.assign(lifecycle.figures, {
    "locks asked": N,
    "locks settled and checked": settled.length,
    failures: lifecycle.failures.length,
    "payouts deferred (float short)": deferred,
    "notional per lock (USDC)": units(notional),
    "wallet USDC after": units(usdc1),
    "wallet EURC after": units(eurc1),
    "wallet USDC used (fees, gas, rate)": units(usdc0 - usdc1),
    "wallet EURC change": units(eurc1 - eurc0),
    "maturity → settled p50 (s)": (settle.p50 / 1000).toFixed(1),
    "maturity → settled p95 (s)": (settle.p95 / 1000).toFixed(1),
    "quote p50 (ms)": Math.round(q.p50),
    "429s waited out": api.rateLimited,
    "API approves skipped (allowance covered)": skippedApproves,
    "run time (min)": ((Date.now() - t0) / 60_000).toFixed(1),
  });
  if (settled.length < N)
    lifecycle.check(false, `${N - settled.length} of ${N} locks did not settle cleanly`);
  lifecycle.save(
    `${settled.length}/${N} locks settled at the locked rate, ${lifecycle.failures.length} failures`,
  );
  saved.add(lifecycle.id);

  const r = summary(receiptMs);
  const a = summary(activeMs);
  Object.assign(confirmation.figures, {
    samples: r.n,
    "submit → receipt p50 (ms)": Math.round(r.p50),
    "submit → receipt p95 (ms)": Math.round(r.p95),
    "submit → receipt max (ms)": Math.round(r.max),
    "submit → API active p50 (ms), unsigned": Math.round(a.p50),
    "submit → API active p95 (ms), unsigned": Math.round(a.p95),
  });
  confirmation.note(
    "Unsigned locks become 'active' in the API when the indexer reads the chain (every 15 s in the hosted sandbox); managed locks are active when POST /v1/locks answers (confirmedAt from the receipt). speed.ts times a managed lock.",
  );
  if (r.n > 0)
    confirmation.check(r.p95 < 2_000, `receipt p95 ${Math.round(r.p95)} ms is not under 2 s`);
  confirmation.save(
    `receipt p50 ${Math.round(r.p50)} ms, p95 ${Math.round(r.p95)} ms over ${r.n} locks`,
  );
  saved.add(confirmation.id);

  await checkWebhooks(api, endpointId, receiver, settled);
  saved.add(hooks.id);
});

async function checkWebhooks(
  api: Api,
  endpointId: string | null,
  receiver: Receiver | null,
  settled: Entry[],
) {
  if (!endpointId) {
    hooks.skip(
      "no receiver: set SOAK_WEBHOOK_PUBLIC_URL (a public https URL that reaches SOAK_WEBHOOK_PORT here) or SOAK_WEBHOOK_URL (a receiver you run)",
    );
    hooks.save("");
    return;
  }
  const ours = new Set(settled.map((e) => e.lock.id));
  type Delivery = {
    id: string;
    eventId: string;
    eventType: string;
    status: string;
    attempts: number;
    log: Array<{ outcome: string; httpStatus: number | null; error: string | null }>;
  };
  const end = Date.now() + int("SOAK_WEBHOOK_WAIT_S", 180) * 1000;
  let all: Delivery[] = [];
  for (;;) {
    all = [];
    let after: string | null = null;
    for (;;) {
      const page: { data: Delivery[]; hasMore: boolean; nextCursor: string | null } =
        await api.must(
          "delivery log",
          "GET",
          `/v1/webhooks/${endpointId}/deliveries?limit=100${after ? `&startingAfter=${after}` : ""}`,
        );
      all.push(...page.data);
      if (!page.hasMore) break;
      after = page.nextCursor;
    }
    if (!all.some((d) => d.status === "pending") || Date.now() > end) break;
    await new Promise((r) => setTimeout(r, 5_000));
  }
  // Which lock each event is about, from the event log.
  const lockOf = new Map<string, string>();
  for (const d of all) {
    const e = await api.must<{ data: { id?: string } }>("event", "GET", `/v1/events/${d.eventId}`);
    if (e.data.id) lockOf.set(d.eventId, e.data.id);
  }
  const by = (s: string) => all.filter((d) => d.status === s).length;
  for (const id of ours) {
    for (const type of ["lock.created", "lock.settled"]) {
      const d = all.find((x) => x.eventType === type && lockOf.get(x.eventId) === id);
      if (!d) hooks.fail(`${type} for lock ${id}: no delivery`);
      else if (d.status !== "succeeded") {
        const last = d.log[d.log.length - 1];
        hooks.fail(
          `${type} for lock ${id}: ${d.status} after ${d.attempts} attempts (${last?.httpStatus ?? "no answer"} ${last?.error ?? ""})`,
        );
      }
      if (receiver && !receiver.has(type, id)) {
        hooks.fail(
          `${type} for lock ${id}: not received (signature-checked) by the local receiver`,
        );
      }
    }
  }
  const attempts = all.reduce((s, d) => s + d.attempts, 0);
  Object.assign(hooks.figures, {
    deliveries: all.length,
    succeeded: by("succeeded"),
    pending: by("pending"),
    failed: by("failed"),
    "HTTP attempts": attempts,
    "first-try deliveries": all.filter((d) => d.status === "succeeded" && d.attempts === 1).length,
    "received and verified locally": receiver ? receiver.events.size : "n/a (external receiver)",
    "bad signatures": receiver ? receiver.rejected : "n/a",
  });
  const rate = all.length ? (100 * by("succeeded")) / all.length : 0;
  hooks.save(`${by("succeeded")}/${all.length} deliveries succeeded (${rate.toFixed(1)}%)`);
  await api.call("DELETE", `/v1/webhooks/${endpointId}`);
  await receiver?.stop();
}

// The webhook receiver may still listen after an error: leave with the recorded exit code.
process.exit();
