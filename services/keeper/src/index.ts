/**
 * keeper worker (Phase 4). On timers, each pass restart-safe and safe to run on two keepers:
 * - webhook deliveries that are due (signed, retried for 24 hours);
 * - KYB cases: poll the provider, approve on LockManager (setKyb), then the customer;
 * - quote.expired for accepted quotes that never reached the chain;
 * - lock.maturing 3 days and 1 day before maturity;
 * - deposit.low at 80% of the deposit, re-armed below 60% (decision P7);
 * - settlement at maturity, defaults after grace outside production (decision P8);
 * - expired idempotency keys;
 * - sandbox only: the mock price pushed to the on-chain stand-in feeds (decision 2026-12-03);
 * - hedge rules: each due payment quoted and locked once (2026-12-04);
 * - sandbox and local only: payouts owed to WeaveOS-held wallets, claimed once the float has them.
 */
import type { Hex } from "viem";
import { RedisMarketState, createAdapters, simOptionsFromEnv, systemClock } from "@certa/adapters";
import { loadConfig, mockPricesAllowed } from "@certa/config";
import { createDb, requireAppRole } from "@certa/db";
import {
  Idempotency,
  deliverDue,
  safeError,
  secretBoxFor,
  syncKyb,
  urlPolicyFor,
} from "@certa/platform";
import { PrismaParamsStore, defaultParams, readSpot } from "@certa/quoting";
import { createRedis, startWorker } from "@certa/runtime";
import { hedgeRunnerFromEnv, runDueRules } from "@certa/api/hedge-rules";
import { feedChain, keeperChain, kybApprover, payoutChain } from "./chain.js";
import { claimOwedPayouts } from "./payouts.js";
import {
  expireQuotes,
  markDeposits,
  pushFeeds,
  sendMaturing,
  settleMatured,
  settleState,
} from "./jobs.js";

/** Anvil's well-known account 0: a public test key, only ever used on the local chain. */
const ANVIL_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const config = loadConfig();
const env = process.env;
const db = createDb(config.databaseUrl);
await requireAppRole(db, config.env);
// The simulated market (sandbox, sim adapters) is shared through Redis with the API and the
// hedger, so the price pushed on-chain is the one they quote and fill at.
const redis = config.adapters.priceFeed === "sim" ? createRedis(config.redisUrl) : null;
const adapters = createAdapters(
  config,
  redis
    ? {
        sim: {
          ...simOptionsFromEnv(env, config.pricing.model),
          state: new RedisMarketState(redis, systemClock),
        },
      }
    : {},
);
const secretBox = secretBoxFor(config.env, env.CERTA_ENCRYPTION_KEY);
const keyOf = (name: string) =>
  (env[name] || (config.env === "local" ? ANVIL_KEY_0 : undefined)) as Hex | undefined;
const keeperKey = keyOf("KEEPER_PRIVATE_KEY");
const complianceKey = keyOf("COMPLIANCE_PRIVATE_KEY");
const chain = keeperKey ? keeperChain(config, keeperKey) : null;
const approveOnChain = complianceKey ? kybApprover(config, complianceKey) : null;
const mark = {
  config,
  clock: systemClock,
  priceFeeds: adapters.priceFeeds,
  params: new PrismaParamsStore(db, defaultParams(config)),
};

const { log, onClose } = await startWorker({
  name: "keeper",
  healthPort: Number(env.HEALTH_PORT ?? 4012),
});

/** Run `fn` every `ms`, never two passes of the same job at once. */
function every(name: string, ms: number, fn: () => Promise<unknown>) {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    fn()
      .then((r) => {
        if (r && typeof r === "object" && Object.values(r).some((v) => v !== 0)) {
          log.info({ job: name, ...r }, "keeper pass");
        } else if (typeof r === "number" && r > 0) {
          log.info({ job: name, count: r }, "keeper pass");
        }
      })
      .catch((err) => log.error({ err: safeError(err), job: name }, "keeper pass failed"))
      .finally(() => {
        running = false;
      });
  }, ms);
  onClose(() => clearInterval(timer));
}

/**
 * An interval in seconds from env, as milliseconds. Empty counts as unset (`KEY=` in `.env`
 * reads as ""; `Number("")` is 0, which made the job run in a tight loop). Anything that is not
 * a positive number stops the keeper at start.
 */
const seconds = (name: string, fallback: number) => {
  const raw = env[name]?.trim();
  const s = raw ? Number(raw) : fallback;
  if (!Number.isFinite(s) || s <= 0) {
    throw new Error(`${name} must be a positive number of seconds, not "${raw}"`);
  }
  return s * 1000;
};

every("webhooks", seconds("KEEPER_WEBHOOK_INTERVAL_S", 2), () =>
  deliverDue(db, { secretBox, policy: urlPolicyFor(config.env) }),
);
every("idempotency", seconds("KEEPER_SWEEP_INTERVAL_S", 3_600), () =>
  new Idempotency(db, () => new Date()).sweep(),
);
every("maturing", seconds("KEEPER_MATURING_INTERVAL_S", 60), () =>
  sendMaturing(db, config.chain.id, new Date()),
);
every("deposits", seconds("KEEPER_MARK_INTERVAL_S", 60), () =>
  markDeposits(db, mark, config.chain.id, new Date(), log),
);

if (approveOnChain) {
  every("kyb", seconds("KEEPER_KYB_INTERVAL_S", 10), () =>
    syncKyb({ db, checks: adapters.kyb, approveOnChain, now: () => new Date(), log }),
  );
} else {
  log.warn({}, "No LockManager or COMPLIANCE_PRIVATE_KEY: KYB cases are not being decided.");
}

if (chain) {
  every("quotes", seconds("KEEPER_EXPIRY_INTERVAL_S", 30), () =>
    expireQuotes(db, chain, new Date()),
  );
  // Where the last settlement pass stopped, so the next carries on from there.
  const settlement = settleState();
  every("settlement", seconds("KEEPER_SETTLE_INTERVAL_S", 60), () =>
    settleMatured(db, chain, config.env, new Date(), log, { state: settlement }),
  );
} else {
  log.warn(
    {},
    "No LockManager/Settlement or KEEPER_PRIVATE_KEY: quote expiry and settlement are off.",
  );
}

// Hedge rules (2026-12-04): every due payment of every active rule, quoted and locked through
// the API's own code. Safe on any number of keepers: each payment is claimed once.
const hedgeRedis = createRedis(config.redisUrl);
const hedgeRules = hedgeRunnerFromEnv({ config, adapters, db, redis: hedgeRedis, log });
if (!hedgeRules.quoting || !hedgeRules.locks.chain) {
  log.warn(
    {},
    "No quote signer (PRICER_PRIVATE_KEY) or LockManager: managed hedge rules will fail with UNAVAILABLE; notify rules still run.",
  );
}
every("hedge-rules", seconds("KEEPER_HEDGE_RULES_INTERVAL_S", 15), () => runDueRules(hedgeRules));
onClose(() => hedgeRedis.disconnect());

// Payouts owed to WeaveOS-held sandbox wallets (Settlement's float was short at settlement):
// claimed into the wallet once the float covers them. Managed wallets exist only here.
// WindowSettlement (window locks) owes from its own float: claimed the same way.
const payouts =
  config.env === "local" || config.env === "sandbox"
    ? (["Settlement", "WindowSettlement"] as const).flatMap((c) => payoutChain(config, c) ?? [])
    : [];
if (payouts.length) {
  every("payouts", seconds("KEEPER_CLAIM_INTERVAL_S", 120), async () => {
    const total = { claimed: 0, waiting: 0, failed: 0 };
    for (const p of payouts) {
      const r = await claimOwedPayouts(db, p, (cipher) => secretBox.open(cipher) as Hex, log);
      total.claimed += r.claimed;
      total.waiting += r.waiting;
      total.failed += r.failed;
    }
    return total;
  });
}

// Mock prices on chain: only where the API may quote on them (local runs and the sandbox
// deployment on Arc testnet). Elsewhere the stand-in feeds are someone else's to feed.
// The simulated market follows the live EUR/USD price, so a move or shock set on it reaches the
// stand-in feeds within a pass: PushedPriceFeed has no jump or heartbeat limit, and the keeper
// pushes both feeds together (OracleAdapter refuses prices in the seconds between the two).
const scriptedPrices = config.adapters.priceFeed === "mock" || config.adapters.priceFeed === "sim";
if (scriptedPrices && mockPricesAllowed(config)) {
  const feederKey = keyOf("FEEDER_PRIVATE_KEY");
  const feeds = feederKey ? feedChain(config, feederKey) : null;
  if (feeds) {
    every("feeds", seconds("KEEPER_FEED_INTERVAL_S", 60), () =>
      pushFeeds(async () => (await readSpot(mark, "USDC/EURC")).spot, feeds, log),
    );
  } else {
    log.warn(
      {},
      "No stand-in feeds or FEEDER_PRIVATE_KEY: the on-chain price will go stale and locks will fail.",
    );
  }
}

onClose(async () => {
  await db.$disconnect();
  redis?.disconnect();
});
