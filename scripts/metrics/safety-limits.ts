/**
 * Metric 5a and 5c, the limits, through the API's quotes (POST /v1/quotes runs RiskManager's
 * checkNewLock, the same check createLock runs on-chain, before it signs anything):
 *
 * 5a. Per-lock limit: $100K in config and on RiskManager (the owner's text said $50K/$60K; the
 *     limit was raised to $100K on 2026-12-03). A $110K quote is refused LIMIT_EXCEEDED with
 *     limit PER_LOCK; a $100K quote is not refused for PER_LOCK (it may still be refused for
 *     pool utilisation or venue depth in the small sandbox pool: the reason is reported).
 *
 * 5c. Pool use cap, 60%: from the pool's on-chain totalAssets and reservedAssets and
 *     LockManager's reserveBps, the largest notional the cap allows is computed exactly; a
 *     quote of that notional is not refused for POOL_UTILISATION and one of a minor unit more
 *     is. With METRICS_UTIL_FILL=1 it also opens a lock that takes the pool to just under the
 *     cap, checks the next 1 USDC lock is refused, and cancels the filler (needs about 6% of
 *     the filler's notional in USDC in the wallet for its deposit and fee; the cancel refunds
 *     most of it).
 *
 *   CERTA_API_KEY=sk_test_… METRICS_WALLET_PRIVATE_KEY=0x… pnpm --filter @certa/metrics limits
 *
 * The wallet only signs in fill mode; without it, quotes need a customer, which needs a wallet
 * address: METRICS_WALLET_PRIVATE_KEY is read for its address.
 */
import type { Hex } from "viem";
import { Api } from "./lib/api.js";
import { LOCK_MANAGER_ABI, POOL_ABI, RISK_ABI, Wallet, arc } from "./lib/chain.js";
import { apiKey, apiUrl, opt, privateKey, runId } from "./lib/env.js";
import { ensureCustomer, lockUnsigned, quote, waitForStatus } from "./lib/flow.js";
import { reserveOf, units, utilisationBoundary, utilisationRefuses } from "./lib/math.js";
import { Recorder } from "./lib/report.js";
import { guard, log as logger } from "./lib/run.js";

const log = logger("limits");
const chain = arc();
const RUN = runId();
const perLock = new Recorder(
  "limit-per-lock",
  "Per-lock limit ($100K)",
  RUN,
  "$110K refused LIMIT_EXCEEDED/PER_LOCK at quote; $100K not refused for PER_LOCK",
  chain.tx,
);
const util = new Recorder(
  "limit-utilisation",
  "Pool use cap (60%)",
  RUN,
  "refused POOL_UTILISATION exactly past the 60% bound computed from on-chain reserves",
  chain.tx,
);

const USD = 1_000_000n;

await guard([perLock, util], async (saved) => {
  const api = new Api(apiUrl(), apiKey(), log);
  const wallet = new Wallet(chain, privateKey("METRICS_WALLET_PRIVATE_KEY", "the customer wallet"));
  const customerId = await ensureCustomer(api, wallet.address, "WeaveOS metrics");
  const ask = (usdcNotional: bigint) =>
    quote(api, null, { customerId, side: "sell_base", usdcNotional });
  const reason = (r: Awaited<ReturnType<typeof ask>>) =>
    r.ok
      ? "quoted"
      : `${r.error.code}${r.error.detail?.limit ? `/${String(r.error.detail.limit)}` : ""}`;

  // ---- 5a
  {
    const limits = await api.must<{ perLock: string }>("limits", "GET", "/v1/limits");
    const [onchainPerLock] = await chain.client.readContract({
      address: chain.addr.risk,
      abi: RISK_ABI,
      functionName: "limits",
    });
    perLock.check(
      limits.perLock === (100_000n * USD).toString(),
      `GET /v1/limits says ${limits.perLock}`,
    );
    perLock.check(onchainPerLock === 100_000n * USD, `RiskManager.maxPerLock is ${onchainPerLock}`);
    const over = await ask(110_000n * USD);
    perLock.check(
      !over.ok && over.error.code === "LIMIT_EXCEEDED" && over.error.detail?.limit === "PER_LOCK",
      `$110K was ${reason(over)}, not LIMIT_EXCEEDED/PER_LOCK`,
    );
    const at = await ask(100_000n * USD);
    perLock.check(
      at.ok || at.error.detail?.limit !== "PER_LOCK",
      `$100K was refused for PER_LOCK (${at.ok ? "" : at.error.message})`,
    );
    Object.assign(perLock.figures, {
      "GET /v1/limits perLock": units(BigInt(limits.perLock)),
      "RiskManager maxPerLock": units(onchainPerLock),
      "$110,000": reason(over),
      "$100,000": reason(at),
      "$110,000 message": over.ok ? "" : over.error.message,
    });
    if (!at.ok) {
      perLock.note(
        `$100K is refused for another reason, as expected in the small sandbox pool: ${reason(at)} (${at.error.message})`,
      );
    }
    perLock.save(`$110K → ${reason(over)}; $100K → ${reason(at)} (not PER_LOCK)`);
    saved.add(perLock.id);
  }

  // ---- 5c
  const state = async () => {
    const [totalAssets, reserved, limits, params] = await Promise.all([
      chain.client.readContract({
        address: chain.addr.pool,
        abi: POOL_ABI,
        functionName: "totalAssets",
      }),
      chain.client.readContract({
        address: chain.addr.pool,
        abi: POOL_ABI,
        functionName: "reservedAssets",
      }),
      chain.client.readContract({
        address: chain.addr.risk,
        abi: RISK_ABI,
        functionName: "limits",
      }),
      chain.client.readContract({
        address: chain.addr.lockManager,
        abi: LOCK_MANAGER_ABI,
        functionName: "params",
      }),
    ]);
    return {
      totalAssets,
      reserved,
      capBps: BigInt(limits[3]),
      reserveBps: BigInt(params[4]),
    };
  };

  const s0 = await state();
  util.check(s0.capBps === 6_000n, `RiskManager's utilisation cap is ${s0.capBps} bps, not 6000`);
  let probed = false;
  for (let attempt = 0; attempt < 3 && !probed; attempt++) {
    const s = await state();
    const b = utilisationBoundary(s);
    if (!b) {
      util.fail(
        `the pool is already at its cap: reserved ${units(s.reserved)} of ${units(s.totalAssets)}`,
      );
      break;
    }
    if (b.maxNotional + 1n > 100_000n * USD) {
      util.skip(
        `the cap allows ${units(b.maxNotional)} USDC, above the per-lock limit: the pool is too large to probe by quote`,
      );
      break;
    }
    const inside = await ask(b.maxNotional);
    const outside = await ask(b.maxNotional + 1n);
    const s2 = await state();
    if (s2.totalAssets !== s.totalAssets || s2.reserved !== s.reserved) {
      log("the pool changed while probing; again");
      continue;
    }
    probed = true;
    util.check(
      inside.ok || inside.error.detail?.limit !== "POOL_UTILISATION",
      `${units(b.maxNotional)} USDC (reserve ${units(reserveOf(b.maxNotional, s.reserveBps))}) was refused for utilisation`,
    );
    util.check(
      !outside.ok &&
        outside.error.code === "LIMIT_EXCEEDED" &&
        outside.error.detail?.limit === "POOL_UTILISATION",
      `${units(b.maxNotional + 1n)} USDC was ${reason(outside)}, not LIMIT_EXCEEDED/POOL_UTILISATION`,
    );
    util.check(
      utilisationRefuses(s, reserveOf(b.maxNotional + 1n, s.reserveBps)) &&
        !utilisationRefuses(s, reserveOf(b.maxNotional, s.reserveBps)),
      "the computed bound is not the edge",
    );
    Object.assign(util.figures, {
      "pool total assets (USDC)": units(s.totalAssets),
      "pool reserved (USDC)": units(s.reserved),
      "cap (bps)": s.capBps.toString(),
      "reserve per lock (bps)": s.reserveBps.toString(),
      "largest allowed reserve (USDC)": units(b.maxReserve),
      "largest allowed notional (USDC)": units(b.maxNotional),
      [`${units(b.maxNotional)} USDC`]: reason(inside),
      [`${units(b.maxNotional + 1n)} USDC`]: reason(outside),
      "utilisation at the bound (%)": (
        Number(((s.reserved + b.maxReserve) * 1_000_000n) / s.totalAssets) / 10_000
      ).toFixed(4),
    });
  }
  if (!probed && util.failures.length === 0 && !util.figures["cap (bps)"]) {
    util.fail("the pool kept changing while probing (3 tries)");
  }

  if (opt("METRICS_UTIL_FILL") === "1" && util.failures.length === 0)
    await fill(api, wallet, customerId, state);
  util.save(
    `bound ${String(util.figures["largest allowed notional (USDC)"] ?? "?")} USDC: inside ${String(
      util.figures[`${String(util.figures["largest allowed notional (USDC)"])} USDC`] ?? "?",
    )}, one minor unit more refused POOL_UTILISATION`,
  );
  saved.add(util.id);
});

/** Open one lock up to just under the cap, check the next lock is refused, cancel the filler. */
async function fill(
  api: Api,
  wallet: Wallet,
  customerId: string,
  state: () => Promise<{
    totalAssets: bigint;
    reserved: bigint;
    capBps: bigint;
    reserveBps: bigint;
  }>,
) {
  const s = await state();
  const b = utilisationBoundary(s);
  if (!b || b.maxNotional < 2n * USD) return util.note("fill: no room to fill");
  const size = b.maxNotional - USD / 2n; // leaves less than one 1 USDC lock of room
  const q = await quote(api, null, { customerId, side: "sell_base", usdcNotional: size });
  if (!q.ok)
    return util.fail(`fill: the filler quote was refused: ${q.error.code} ${q.error.message}`);
  await wallet.ensureAllowance(chain.addr.usdc, chain.addr.lockManager, size / 5n, size);
  const filler = await lockUnsigned(api, chain, wallet, q.quote.id, `util-fill-${RUN}`);
  util.tx("filler createLock", filler.createTx);
  const next = await quote(api, null, { customerId, side: "sell_base", usdcNotional: USD });
  util.check(
    !next.ok && next.error.detail?.limit === "POOL_UTILISATION",
    `with the pool filled, a 1 USDC lock was ${next.ok ? "quoted" : next.error.code}`,
  );
  const after = await state();
  util.figures["fill: filler (USDC)"] = units(size);
  util.figures["fill: utilisation after (%)"] = (
    Number((after.reserved * 1_000_000n) / after.totalAssets) / 10_000
  ).toFixed(4);
  util.figures["fill: next 1 USDC lock"] = next.ok
    ? "quoted"
    : `${next.error.code}/${String(next.error.detail?.limit)}`;
  const c = await api.must<{ transactions: Array<{ to: Hex; data: Hex }>; cost: string }>(
    "cancel filler",
    "POST",
    `/v1/locks/${filler.lock.id}/cancel`,
    {},
  );
  for (const t of c.transactions) util.tx("filler cancel", (await wallet.send(t.to, t.data)).hash);
  await waitForStatus(api, filler.lock.id, ["cancelled"], 120_000);
  util.figures["fill: cancel cost (USDC)"] = units(BigInt(c.cost));
}
