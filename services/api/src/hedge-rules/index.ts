/**
 * Hedge rules for the keeper (`@certa/api/hedge-rules`): the runner, built from the same
 * environment as the API's own quote engine and lock chain, so a scheduled run quotes and locks
 * exactly as POST /v1/quotes and POST /v1/locks do.
 */
import type { Adapters } from "@certa/adapters";
import type { CertaConfig } from "@certa/config";
import type { PrismaClient } from "@certa/db";
import { safeError, secretBoxFor } from "@certa/platform";
import type { Redis } from "ioredis";
import { lockChainFromConfig, quotingFromEnv } from "../v1/wiring.js";
import type { HedgeRunnerDeps, HedgeRunnerLog } from "./runner.js";

export {
  MAX_ATTEMPTS,
  RESUME_AFTER_MS,
  claimNext,
  runDueRules,
  runNext,
  type HedgeRunnerDeps,
  type HedgeRunnerLog,
} from "./runner.js";

/**
 * The runner's dependencies from the environment: PRICER_PRIVATE_KEY (anvil's key 0 locally)
 * and the deployed LockManager for quotes, CERTA_ENCRYPTION_KEY for the managed wallets' keys,
 * REDIS_URL for the per-customer quote cap the API shares. Without a quote engine, `notify`
 * rules still run and `managed` runs end as failed (UNAVAILABLE) after their tries.
 */
export function hedgeRunnerFromEnv(o: {
  config: CertaConfig;
  adapters: Adapters;
  db: PrismaClient;
  redis: Redis;
  log: HedgeRunnerLog;
  env?: Record<string, string | undefined>;
}): HedgeRunnerDeps {
  const env = o.env ?? process.env;
  let quoting = null;
  try {
    quoting = quotingFromEnv(o.config, o.adapters, o.db, o.redis, env);
  } catch (e) {
    // The API refuses to start for the same reason; the keeper's other jobs carry on.
    o.log.error({ err: safeError(e) }, "hedge rules cannot quote here");
  }
  const chain = lockChainFromConfig(o.config);
  return {
    db: o.db,
    quoting,
    locks: {
      env: o.config.env,
      chain,
      secretBox: secretBoxFor(o.config.env, env.CERTA_ENCRYPTION_KEY ?? ""),
      config: o.config,
      quoting,
    },
    now: () => new Date(),
    log: o.log,
  };
}
