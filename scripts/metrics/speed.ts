/**
 * Metric 6, speed:
 *
 * quote-latency: POST /v1/quotes timed from this machine, at a polite rate (one every
 *   SPEED_QUOTE_GAP_MS, default 2.5 s, under the 30 a minute cap), SPEED_QUOTES of them
 *   (default 40). Target: p95 under 500 ms. The round trip to the API is measured too (GET
 *   /v1/limits, which does no pricing), so the report shows how much of a quote is the network.
 *
 * lock-speed: createLock submitted to its receipt on Arc, for SPEED_LOCKS locks (default 3) the
 *   wallet signs. Target: p95 under 2 s. The time to the API reporting the lock `active` is
 *   shown too; for an `unsigned` lock it waits for the indexer (every 15 s in the hosted
 *   sandbox). With METRICS_SPEED_MANAGED_CUSTOMER_ID (a sandbox customer with a WeaveOS-held
 *   wallet holding at least 2 USDC) it also times one managed lock: POST /v1/locks answers once
 *   the receipt is in, already `active` with `confirmedAt` (needs the API with the receipt fast
 *   path). The locks are time-travelled to maturity afterwards so their funds come back.
 *
 *   CERTA_API_KEY=sk_test_… METRICS_WALLET_PRIVATE_KEY=0x… pnpm --filter @certa/metrics speed
 */
import type { Address } from "viem";
import { Api, sleep } from "./lib/api.js";
import { Wallet, arc } from "./lib/chain.js";
import { apiKey, apiUrl, bigintEnv, int, opt, privateKey, runId } from "./lib/env.js";
import { advance, ensureCustomer, lockUnsigned, quote, type Lock } from "./lib/flow.js";
import { summary } from "./lib/math.js";
import { Recorder } from "./lib/report.js";
import { guard, log as logger } from "./lib/run.js";

const log = logger("speed");
const chain = arc();
const RUN = runId();
const quotes = new Recorder(
  "quote-latency",
  "Quote latency",
  RUN,
  "POST /v1/quotes p95 under 500 ms (client-side, network included)",
  chain.tx,
);
const locks = new Recorder(
  "lock-speed",
  "Lock confirmation (submit to receipt)",
  RUN,
  "createLock submitted to receipt on Arc, p95 under 2 s",
  chain.tx,
);

const ms = (v: number) => (Number.isFinite(v) ? Math.round(v) : null);

await guard([quotes, locks], async (saved) => {
  const api = new Api(apiUrl(), apiKey(), log);
  const wallet = new Wallet(chain, privateKey("METRICS_WALLET_PRIVATE_KEY", "the customer wallet"));
  const notional = bigintEnv("SPEED_NOTIONAL_MINOR", 1_000_000n);
  const customerId = await ensureCustomer(api, wallet.address, "WeaveOS metrics");

  // ---- Quote latency
  {
    const n = int("SPEED_QUOTES", 40);
    const gap = int("SPEED_QUOTE_GAP_MS", 2_500);
    const took: number[] = [];
    const rtt: number[] = [];
    let refused = 0;
    for (let i = 0; i < n; i++) {
      const started = Date.now();
      const r = await quote(api, null, {
        customerId,
        side: i % 2 === 0 ? "sell_base" : "buy_base",
        usdcNotional: notional,
      });
      if (r.ok) took.push(r.ms);
      else {
        refused++;
        quotes.note(`quote ${i + 1} refused: ${r.error.code} ${r.error.message}`);
      }
      if (i % 4 === 0) rtt.push((await api.call("GET", "/v1/limits")).ms);
      await sleep(Math.max(0, gap - (Date.now() - started)));
    }
    const s = summary(took);
    const net = summary(rtt);
    quotes.check(s.n > 0, "no quote was answered");
    if (s.n > 0) quotes.check(s.p95 < 500, `p95 ${Math.round(s.p95)} ms is not under 500 ms`);
    quotes.check(refused === 0, `${refused} of ${n} quotes were refused`);
    Object.assign(quotes.figures, {
      quotes: s.n,
      refused,
      "p50 (ms)": ms(s.p50),
      "p95 (ms)": ms(s.p95),
      "max (ms)": ms(s.max),
      "round trip, GET /v1/limits p50 (ms)": ms(net.p50),
      "round trip p95 (ms)": ms(net.p95),
      "p50 less the round trip (ms)": ms(s.p50 - net.p50),
      "rate limited (429s waited)": api.rateLimited,
      "gap between quotes (ms)": gap,
    });
    quotes.save(
      `p50 ${ms(s.p50)} ms, p95 ${ms(s.p95)} ms over ${s.n} quotes (round trip p50 ${ms(net.p50)} ms)`,
    );
    saved.add(quotes.id);
  }

  // ---- Lock confirmation
  const n = int("SPEED_LOCKS", 3);
  const receipt: number[] = [];
  const active: number[] = [];
  const opened: string[] = [];
  await wallet.ensureAllowance(chain.addr.usdc, chain.addr.lockManager, notional, notional * 100n);
  await wallet.ensureAllowance(chain.addr.usdc, chain.addr.settlement, notional, notional * 100n);
  for (let i = 0; i < n; i++) {
    const q = await quote(api, null, { customerId, side: "sell_base", usdcNotional: notional });
    if (!q.ok) {
      locks.fail(`quote refused: ${q.error.code} ${q.error.message}`);
      continue;
    }
    const l = await lockUnsigned(api, chain, wallet, q.quote.id, `speed-${RUN}-${i}`);
    locks.tx(`lock ${i + 1} createLock`, l.createTx);
    receipt.push(l.receiptMs);
    if (l.activeMs !== null) active.push(l.activeMs);
    opened.push(l.lock.id);
    log(`lock ${i + 1}: receipt ${Math.round(l.receiptMs)} ms, active after ${l.activeMs} ms`);
  }
  const r = summary(receipt);
  const a = summary(active);
  if (r.n > 0) locks.check(r.p95 < 2_000, `receipt p95 ${Math.round(r.p95)} ms is not under 2 s`);
  Object.assign(locks.figures, {
    "unsigned locks": r.n,
    "submit to receipt p50 (ms)": ms(r.p50),
    "submit to receipt p95 (ms)": ms(r.p95),
    "submit to receipt max (ms)": ms(r.max),
    "unsigned: submit to API active p50 (ms)": ms(a.p50),
    "unsigned: submit to API active p95 (ms)": ms(a.p95),
  });
  locks.note(
    "An unsigned lock is active in the API once the indexer reads it (every 15 s in the hosted sandbox); a managed lock is active when POST /v1/locks answers.",
  );

  const managedCustomer = opt("METRICS_SPEED_MANAGED_CUSTOMER_ID");
  if (managedCustomer) await managed(api, managedCustomer, notional, opened);
  else locks.note("no METRICS_SPEED_MANAGED_CUSTOMER_ID: the managed fast path was not timed");

  // Recycle: take the locks to maturity so the keeper settles them and the funds come back.
  for (const id of opened) {
    await advance(api, id, "maturity").catch((e: unknown) =>
      locks.note(`could not advance ${id}: ${e instanceof Error ? e.message : String(e)}`),
    );
  }
  locks.save(
    `receipt p50 ${ms(r.p50)} ms, p95 ${ms(r.p95)} ms over ${r.n} locks${
      locks.figures["managed: POST /v1/locks (ms)"] !== undefined
        ? `; managed lock active in ${String(locks.figures["managed: POST /v1/locks (ms)"])} ms`
        : ""
    }`,
  );
  saved.add(locks.id);
});

/** One managed lock: POST /v1/locks returns when the receipt is in, active with confirmedAt. */
async function managed(api: Api, customerId: string, notional: bigint, opened: string[]) {
  const c = await api.must<{ managedWallet: Address | null; kybStatus: string }>(
    "managed customer",
    "GET",
    `/v1/customers/${customerId}`,
  );
  if (!c.managedWallet) return locks.fail(`customer ${customerId} has no WeaveOS-held wallet`);
  const q = await quote(api, null, {
    customerId,
    side: "sell_base",
    usdcNotional: notional,
    wallet: c.managedWallet,
  });
  if (!q.ok) return locks.fail(`managed quote refused: ${q.error.code} ${q.error.message}`);
  const t0 = performance.now();
  const res = await api.call<Lock>("POST", "/v1/locks", {
    quoteId: q.quote.id,
    execution: "managed",
    reference: `speed-managed-${RUN}`,
  });
  const took = performance.now() - t0;
  if (res.status !== 201 && res.status !== 200) {
    return locks.fail(`managed lock refused: HTTP ${res.status} ${JSON.stringify(res.body)}`);
  }
  const l = res.body;
  opened.push(l.id);
  for (const h of l.submitted ?? []) locks.tx("managed lock", h);
  locks.figures["managed: POST /v1/locks (ms)"] = Math.round(took);
  locks.figures["managed: status in the answer"] = l.status;
  locks.figures["managed: confirmedAt"] = l.confirmedAt ?? null;
  if (l.status !== "active" || !l.confirmedAt) {
    locks.note(
      "the managed lock was not active in the answer: the API does not have the receipt fast path yet (it is in this change; deploy it)",
    );
  } else {
    locks.check(took < 2_000 + 1_000, `the managed lock took ${Math.round(took)} ms to answer`);
  }
}
