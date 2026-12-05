/**
 * Metric 5b, the kill switch: with RiskManager paused, new locks are refused (the API's quote
 * says LIMIT_EXCEEDED with limit PAUSED) while a lock opened before the pause still settles.
 *
 *   1. Preflight: the pause key holds RISK or PAUSER, the admin key holds DEFAULT_ADMIN_ROLE
 *      (RiskManager.unpause is admin-only), and RiskManager is not already paused (a pause
 *      someone else made is never lifted by this script).
 *   2. Open a 1 USDC lock and wait for it to be active.
 *   3. RiskManager.pause() from the pause key; quotes are refused PAUSED (the pricing service
 *      reads the flag from the chain, so the script waits for the refusal, up to two minutes).
 *   4. Time-travel the lock to maturity: the keeper settles it while paused; the payout is
 *      checked on the chain as in the soak.
 *   5. Always, in a finally: RiskManager.unpause() from the admin key; then a quote works again.
 *
 *   CERTA_API_KEY=sk_test_… METRICS_WALLET_PRIVATE_KEY=0x… \
 *   RISK_PRIVATE_KEY=0x… RISK_ADMIN_PRIVATE_KEY=0x… pnpm --filter @certa/metrics kill-switch
 *
 * RISK_ADMIN_PRIVATE_KEY may be the same key as RISK_PRIVATE_KEY when it holds both roles (the
 * sandbox deployer does). While paused, nobody can open a lock on the sandbox: run it when
 * nobody else is testing, and expect about five minutes paused.
 */
import { encodeFunctionData, keccak256, toHex, zeroHash, type Hex } from "viem";
import { Api, Pacer, sleep } from "./lib/api.js";
import { RISK_ABI, Wallet, arc } from "./lib/chain.js";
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

const log = logger("kill-switch");
const chain = arc();
const rec = new Recorder(
  "kill-switch",
  "Kill switch (pause)",
  runId(),
  "paused: new locks refused PAUSED; a lock opened before the pause settles; unpaused afterwards",
  chain.tx,
);

const RISK = keccak256(toHex("certa.role.RISK"));
const PAUSER = keccak256(toHex("certa.role.PAUSER"));

const readPaused = () =>
  chain.client.readContract({ address: chain.addr.risk, abi: RISK_ABI, functionName: "paused" });
const hasRole = (role: Hex, who: Hex) =>
  chain.client.readContract({
    address: chain.addr.risk,
    abi: RISK_ABI,
    functionName: "hasRole",
    args: [role, who],
  });

await guard([rec], async () => {
  const api = new Api(apiUrl(), apiKey(), log);
  const wallet = new Wallet(chain, privateKey("METRICS_WALLET_PRIVATE_KEY", "the customer wallet"));
  const pauser = new Wallet(
    chain,
    privateKey("RISK_PRIVATE_KEY", "a key with RiskManager's RISK or PAUSER role, to pause"),
  );
  const admin = new Wallet(
    chain,
    privateKey(
      "RISK_ADMIN_PRIVATE_KEY",
      "a key with RiskManager's DEFAULT_ADMIN_ROLE, to unpause (the sandbox deployer)",
    ),
  );
  const notional = bigintEnv("KILL_NOTIONAL_MINOR", 1_000_000n);
  const pacer = new Pacer(20);

  // ---- 1. Preflight: never pause without the means to unpause.
  const [canPause, canPause2, canUnpause, already] = await Promise.all([
    hasRole(RISK, pauser.address),
    hasRole(PAUSER, pauser.address),
    hasRole(zeroHash, admin.address),
    readPaused(),
  ]);
  if (!canPause && !canPause2) {
    rec.skip(`RISK_PRIVATE_KEY's address ${pauser.address} holds neither RISK nor PAUSER`);
    rec.save("");
    return;
  }
  if (!canUnpause) {
    rec.skip(
      `RISK_ADMIN_PRIVATE_KEY's address ${admin.address} lacks DEFAULT_ADMIN_ROLE: it could not unpause`,
    );
    rec.save("");
    return;
  }
  if (already) {
    rec.skip("RiskManager is already paused; this script does not lift a pause it did not make");
    rec.save("");
    return;
  }

  // ---- 2. A lock opened before the pause.
  const customerId = await ensureCustomer(api, wallet.address, "WeaveOS metrics");
  await wallet.ensureAllowance(chain.addr.usdc, chain.addr.lockManager, notional, notional * 100n);
  await wallet.ensureAllowance(chain.addr.usdc, chain.addr.settlement, notional, notional * 100n);
  const q = await quote(api, pacer, { customerId, side: "sell_base", usdcNotional: notional });
  if (!q.ok) throw new Error(`quote refused before the pause: ${q.error.code} ${q.error.message}`);
  const opened = await lockUnsigned(api, chain, wallet, q.quote.id, `kill-switch-${rec.runId}`);
  rec.tx("createLock (before the pause)", opened.createTx);

  // ---- 3. Pause.
  let paused = false;
  const t0 = Date.now();
  try {
    const p = await pauser.send(
      chain.addr.risk,
      encodeFunctionData({ abi: RISK_ABI, functionName: "pause" }),
    );
    paused = true;
    rec.tx("RiskManager.pause", p.hash);
    rec.check(await readPaused(), "RiskManager.paused() is false after pause()");
    log("paused; waiting for quotes to be refused");

    let refusal: string | null = null;
    let refusedAfterMs: number | null = null;
    const until = Date.now() + 120_000;
    while (Date.now() < until) {
      const r = await quote(api, pacer, { customerId, side: "sell_base", usdcNotional: notional });
      if (!r.ok) {
        refusal = `${r.error.code}/${String(r.error.detail?.limit ?? "")}`;
        if (r.error.code === "LIMIT_EXCEEDED" && r.error.detail?.limit === "PAUSED") {
          refusedAfterMs = Date.now() - t0;
          break;
        }
      }
      await sleep(2_000);
    }
    rec.check(
      refusedAfterMs !== null,
      `quotes were not refused PAUSED within 2 minutes (last: ${refusal ?? "quoted"})`,
    );
    rec.figures["quote refused"] = refusal ?? "never";
    rec.figures["refused after pause (s)"] =
      refusedAfterMs === null ? null : (refusedAfterMs / 1000).toFixed(1);

    // ---- 4. The lock opened before the pause still settles.
    await advance(api, opened.lock.id, "maturity");
    const l = await waitForStatus(api, opened.lock.id, ["settled"], 420_000, 3_000);
    rec.tx("settle while paused (keeper)", l.chain.closeTx);
    rec.check(await readPaused(), "RiskManager was unpaused before the lock settled");
    const check = await checkSettled(chain, l);
    for (const r of check.reasons) rec.fail(`settled while paused: ${r}`);
    Object.assign(rec.figures, {
      lock: l.id,
      "settled while paused": true,
      "EURC paid": units(check.paid),
      rate: l.rate,
    });
  } finally {
    // ---- 5. Always unpause what this script paused.
    if (paused || (await readPaused().catch(() => false))) {
      for (let i = 0; i < 3; i++) {
        try {
          const u = await admin.send(
            chain.addr.risk,
            encodeFunctionData({ abi: RISK_ABI, functionName: "unpause" }),
          );
          rec.tx("RiskManager.unpause", u.hash);
          break;
        } catch (e) {
          log(`unpause failed (${e instanceof Error ? e.message : String(e)}); again`);
          await sleep(5_000);
        }
      }
      const still = await readPaused();
      if (still) {
        rec.fail(
          "RiskManager is STILL PAUSED: unpause it now with the admin key (cast send … unpause())",
        );
      }
      rec.figures["paused for (s)"] = ((Date.now() - t0) / 1000).toFixed(0);
    }
  }

  // ---- After: quotes work again (the pricing service may take a moment to see it).
  let back = false;
  const until = Date.now() + 120_000;
  while (Date.now() < until && !back) {
    const r = await quote(api, pacer, { customerId, side: "sell_base", usdcNotional: notional });
    back = r.ok || r.error.detail?.limit !== "PAUSED";
    if (!back) await sleep(2_000);
  }
  rec.check(back, "quotes were still refused PAUSED 2 minutes after the unpause");
  rec.figures["quotes after unpause"] = back ? "accepted" : "still refused";
  if (opt("RISK_ADMIN_PRIVATE_KEY") === opt("RISK_PRIVATE_KEY")) {
    rec.note("one key paused and unpaused (it holds both roles)");
  }
  rec.save(
    `refused ${String(rec.figures["quote refused"])} while paused; the earlier lock settled; unpaused after ${String(
      rec.figures["paused for (s)"],
    )} s`,
  );
});
