/**
 * The developer sandbox (Phase 5): self-serve sign-up, the testnet faucet, time travel,
 * scenarios and partner activation for markups. Every route answers NOT_AVAILABLE_IN_MODE
 * outside local runs and the sandbox, where there is no real money.
 */
import { randomBytes } from "node:crypto";
import { getAddress, type Address, type Hex } from "viem";
import type { PrismaClient } from "@certa/db";
import {
  addressKey,
  audit,
  modeOf,
  newApiKey,
  safeError,
  sandboxToolsAllowed,
  scopesOfRole,
  type Principal,
} from "@certa/platform";
import { PrismaQuoteStore } from "@certa/quoting";
import { apiKeyView } from "./account.js";
import { ApiError, notFound, wrongState } from "./errors.js";
import { loadLock, lockView, mirrorFor } from "./locks.js";
import { advanceWindowLock, type AdvanceTarget } from "./sandbox-window.js";
import { customerOf, ownCustomer, quoteView, type QuotingDeps } from "./quotes.js";
import type { V1Router } from "./router.js";

/**
 * What the faucet sends (decision X6, lowered 2026-12-03 to spend fewer testnet tokens): 15
 * test USDC per grant (the Quickstart locks 3 USDC; the hosted sandbox sends 5 a grant and 50 a
 * day through the variables below), EURC only when asked
 * for (only `buy_base` needs it), and at most 300 USDC a day across every organisation. The
 * hosted sandbox can change them with SANDBOX_FAUCET_USDC_MINOR, SANDBOX_FAUCET_EURC_MINOR and
 * SANDBOX_FAUCET_DAILY_USDC_MINOR.
 */
export interface FaucetAmounts {
  usdc: bigint;
  eurc: bigint;
  dailyUsdc: bigint;
}
export const DEFAULT_FAUCET: FaucetAmounts = {
  usdc: 15_000_000n,
  eurc: 15_000_000n,
  dailyUsdc: 300_000_000n,
};

/** Faucet amounts from the environment; a value that is not a positive integer is an error. */
export function faucetAmountsFromEnv(env: Record<string, string | undefined>): FaucetAmounts {
  const read = (name: string, fallback: bigint): bigint => {
    const v = env[name];
    if (v === undefined || v === "") return fallback;
    if (!/^[1-9][0-9]{0,15}$/.test(v)) {
      throw new Error(`${name} must be a positive whole number of minor units (6 decimals)`);
    }
    return BigInt(v);
  };
  return {
    usdc: read("SANDBOX_FAUCET_USDC_MINOR", DEFAULT_FAUCET.usdc),
    eurc: read("SANDBOX_FAUCET_EURC_MINOR", DEFAULT_FAUCET.eurc),
    dailyUsdc: read("SANDBOX_FAUCET_DAILY_USDC_MINOR", DEFAULT_FAUCET.dailyUsdc),
  };
}
/**
 * The faucet wallet's floors, minor units: below them the operators are alerted to top it up
 * from faucet.circle.com. SANDBOX_FAUCET_LOW_USDC_MINOR and SANDBOX_FAUCET_LOW_EURC_MINOR;
 * 0 turns that asset's alert off.
 */
export interface FaucetFloors {
  usdc: bigint;
  eurc: bigint;
}
export const DEFAULT_FAUCET_FLOORS: FaucetFloors = { usdc: 20_000_000n, eurc: 10_000_000n };
/** At most one low-balance alert per asset per 6 hours. */
export const FAUCET_ALERT_EVERY_MS = 6 * 3_600_000;

/** Faucet floors from the environment; a value that is not a whole number is an error. */
export function faucetFloorsFromEnv(env: Record<string, string | undefined>): FaucetFloors {
  const read = (name: string, fallback: bigint): bigint => {
    const v = env[name];
    if (v === undefined || v === "") return fallback;
    if (!/^(0|[1-9][0-9]{0,15})$/.test(v)) {
      throw new Error(`${name} must be a whole number of minor units (6 decimals)`);
    }
    return BigInt(v);
  };
  return {
    usdc: read("SANDBOX_FAUCET_LOW_USDC_MINOR", DEFAULT_FAUCET_FLOORS.usdc),
    eurc: read("SANDBOX_FAUCET_LOW_EURC_MINOR", DEFAULT_FAUCET_FLOORS.eurc),
  };
}

/** Lets one alert per key through per window: `take` answers true for the first caller. */
export interface AlertGate {
  take(key: string, windowMs: number): Promise<boolean>;
}

/** The gate in Redis (SET NX PX), so every API process and restart shares it. */
export function redisAlertGate(redis: {
  set(key: string, value: string, px: "PX", ms: number, nx: "NX"): Promise<string | null>;
}): AlertGate {
  return {
    async take(key, windowMs) {
      return (await redis.set(`certa:alert:${key}`, "1", "PX", windowMs, "NX")) === "OK";
    },
  };
}

/** The gate in memory (tests). */
export function memoryAlertGate(now: () => number = Date.now): AlertGate {
  const until = new Map<string, number>();
  return {
    async take(key, windowMs) {
      const t = now();
      if ((until.get(key) ?? 0) > t) return false;
      until.set(key, t + windowMs);
      return true;
    },
  };
}

/** Where the faucet's low-balance alerts go: the risk alerts' channels (Slack, email). */
export interface FaucetAlerts {
  floors: FaucetFloors;
  gate: AlertGate;
  send(subject: string, text: string): Promise<void>;
}

const whole = (minor: bigint) => {
  const units = minor / 1_000_000n;
  const cents = (minor % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return cents ? `${units}.${cents}` : `${units}`;
};

/**
 * Alerts when the faucet wallet is below a floor, or cannot cover one grant, at most once per
 * asset per FAUCET_ALERT_EVERY_MS. Never throws: a request is never failed over its alert.
 */
export async function checkFaucetFloors(
  a: FaucetAlerts | null,
  balances: { usdc: bigint; eurc: bigint },
  grant: { usdc: bigint; eurc: bigint },
  wallet: Address,
  log: { error(o: object, msg: string): void },
): Promise<void> {
  if (!a) return;
  for (const asset of ["USDC", "EURC"] as const) {
    const k = asset === "USDC" ? "usdc" : "eurc";
    const floor = a.floors[k];
    const left = balances[k];
    // A floor of 0 turns the alert off, even for a balance below one grant.
    if (floor === 0n || (left >= floor && left >= grant[k])) continue;
    try {
      if (!(await a.gate.take(`faucet-low:${wallet}:${asset}`, FAUCET_ALERT_EVERY_MS))) continue;
      const why =
        left < floor
          ? `below its floor of ${whole(floor)}`
          : `less than one grant of ${whole(grant[k])}`;
      await a.send(
        `Sandbox faucet low on test ${asset}`,
        `The faucet wallet ${wallet} holds ${whole(left)} test ${asset}, ${why}. Top it up ` +
          "from faucet.circle.com. No further alert for this asset for 6 hours.",
      );
    } catch (e) {
      log.error({ error: safeError(e).message, asset }, "faucet low-balance alert failed");
    }
  }
}

/** One faucet grant per organisation per 24 hours. */
export const FAUCET_EVERY_MS = 24 * 3_600_000;
/** Sign-ups per address per hour. */
export const SIGNUPS_PER_HOUR = 5;

/** The sandbox's chain access: its own contracts (SandboxLockManager) and the faucet wallet. */
export interface SandboxChain {
  /** The chain's clock: the latest block's timestamp, unix seconds. */
  time(): Promise<bigint>;
  /** Settlement.graceFor(createdAt): the default grace of a lock created then, seconds. */
  graceFor(createdAt: bigint): Promise<bigint>;
  /**
   * SandboxLockManager.advanceMaturity from the TIME_TRAVEL key. Null when the configured
   * contracts are the main deployment, which has no time travel.
   */
  advanceMaturity: ((onchainId: bigint, maturity: bigint) => Promise<Hex>) | null;
  /** The faucet wallet's balances, minor units. */
  faucetBalances(): Promise<{ usdc: bigint; eurc: bigint }>;
  /** Send tokens from the faucet wallet; resolves once confirmed. */
  faucetSend(token: "USDC" | "EURC", to: Address, amount: bigint): Promise<Hex>;
  /** The faucet wallet: where sandbox markups are paid when no payout address is given. */
  faucetAddress: Address;
  /** What one grant sends and the daily total; DEFAULT_FAUCET when not given. */
  faucetAmounts?: FaucetAmounts;
  /**
   * FeeRouter.setPartner(partnerId, payout, 0, true) on the sandbox's own contracts, from a
   * key with FeeRouter's admin role; resolves once confirmed. Null where the API holds no such
   * key: everywhere but a local run of the sandbox deployment (anvil's key 0 deployed it).
   */
  activatePartner: ((partnerId: Hex, payout: Address) => Promise<Hex>) | null;
}

/** Sign-ups per address; in memory, so per API process (the sandbox runs one). */
export interface SignupLimiter {
  take(ip: string, nowMs: number): boolean;
}

export function memorySignupLimiter(perHour = SIGNUPS_PER_HOUR): SignupLimiter {
  const seen = new Map<string, number[]>();
  return {
    take(ip, nowMs) {
      // Forget addresses whose window has passed, so the map stays small (as memoryIpLimiter).
      if (seen.size > 10_000) {
        for (const [k, ts] of seen) if (ts.every((t) => nowMs - t >= 3_600_000)) seen.delete(k);
      }
      const recent = (seen.get(ip) ?? []).filter((t) => nowMs - t < 3_600_000);
      if (recent.length >= perHour) {
        seen.set(ip, recent);
        return false;
      }
      recent.push(nowMs);
      seen.set(ip, recent);
      return true;
    },
  };
}

export interface SandboxDeps {
  env: string;
  chain: SandboxChain | null;
  quoting: QuotingDeps | null;
  signups: SignupLimiter;
  /** The faucet wallet's low-balance alerts. Null: none. */
  alerts: FaucetAlerts | null;
  /** How long time travel waits for a just-confirmed lock to be indexed (MIRROR_WAIT_MS). */
  mirrorWaitMs?: number;
}

const notHere = () =>
  new ApiError(
    422,
    "NOT_AVAILABLE_IN_MODE",
    "Sandbox tools exist only in the sandbox (sk_test_ keys), never with real money.",
  );

const noChain = () =>
  new ApiError(503, "UNAVAILABLE", "The sandbox's chain is not configured in this environment.");

const scenarioView = (s: {
  id: string;
  type: string;
  bps: number;
  expiresAt: Date;
  createdAt: Date;
}) => ({
  id: s.id,
  type: s.type,
  bps: s.bps,
  expiresAt: s.expiresAt.toISOString(),
  createdAt: s.createdAt.toISOString(),
});

export function registerSandbox(r: V1Router, d: SandboxDeps): void {
  const allowed = sandboxToolsAllowed(d.env);

  r.op<{ email: string; organisationName?: string }>(
    "sandboxSignup",
    { kind: "public" },
    async (c) => {
      if (!allowed) throw notHere();
      if (!d.signups.take(addressKey(c.req.ip), c.now.getTime())) {
        throw new ApiError(
          429,
          "RATE_LIMITED",
          `At most ${SIGNUPS_PER_HOUR} sandbox sign-ups an hour from one address.`,
          null,
          undefined,
          { "Retry-After": "3600" },
        );
      }
      const email = c.body.email.trim().toLowerCase();
      const user = await c.db.appUser.upsert({ where: { email }, create: { email }, update: {} });
      const org = await c.db.organisation.create({
        data: {
          name: c.body.organisationName?.trim() || `${email.split("@")[0]}'s sandbox`,
          mode: modeOf(d.env),
          partnerId: `0x${randomBytes(32).toString("hex")}`,
        },
      });
      await c.db.member.create({
        data: { organisationId: org.id, userId: user.id, role: "owner" },
      });
      // Markups work from the start where the API can activate the payout address. Best
      // effort: a sign-up never fails over it (POST /v1/sandbox/partner/activate retries).
      let partner: Record<string, string> | null = null;
      if (d.chain?.activatePartner) {
        const payout = d.chain.faucetAddress;
        try {
          const tx = await d.chain.activatePartner(org.partnerId as Hex, payout);
          partner = { payout, tx };
        } catch (e) {
          partner = { error: safeError(e).message };
        }
      }
      const key = newApiKey(modeOf(d.env));
      const row = await c.db.apiKey.create({
        data: {
          organisationId: org.id,
          name: "Sandbox key",
          prefix: key.prefix,
          hash: key.hash,
          mode: org.mode,
          scopes: [...scopesOfRole.owner],
          createdBy: user.id,
        },
      });
      await audit(c.db, { actor: `user:${email}` }, "sandbox.signup", `organisation:${org.id}`, {
        after: { name: org.name, apiKey: row.prefix, partner },
      });
      return {
        status: 201,
        body: { organisationId: org.id, apiKey: { ...apiKeyView(row), secret: key.secret } },
        replayBody: { organisationId: org.id, apiKey: apiKeyView(row) },
      };
    },
  );

  r.op<{ customerId: string; wallet?: string; eurc?: boolean }>(
    "sandboxFaucet",
    { kind: "principal", scope: "lock" },
    async (c) => {
      if (!allowed) throw notHere();
      if (!d.chain) throw noChain();
      const p = c.principal;
      const customer = await customerOf(c.db, p, c.body.customerId);
      const wallets = [
        ...(customer.managedWallet ? [customer.managedWallet] : []),
        ...customer.wallets,
      ];
      const wallet = c.body.wallet ? getAddress(c.body.wallet) : wallets[0];
      if (!wallet || !wallets.includes(wallet)) {
        throw new ApiError(
          400,
          "INVALID_REQUEST",
          "That wallet is not one of this customer's.",
          "wallet",
        );
      }
      const chain = d.chain;
      const amounts = chain.faucetAmounts ?? DEFAULT_FAUCET;
      // Step 1, in its own short transaction: check the limits and record the grant before
      // anything is sent. The send cannot sit inside the request's transaction: if that
      // transaction then failed, the grant would roll back, the router would free the
      // Idempotency-Key, and a retry would pass the 24-hour rule and the daily total and send
      // again. Committed first, the grant counts whatever happens after.
      // The wallet's balances as step 1 read them, for the low-balance alert after it.
      const seen: { balances?: { usdc: bigint; eurc: bigint } } = {};
      const alertIfLow = (balances: { usdc: bigint; eurc: bigint }) =>
        checkFaucetFloors(d.alerts, balances, amounts, chain.faucetAddress, c.req.log);
      const step1 = (c.db as PrismaClient).$transaction(
        async (tx) => {
          // One grant at a time per organisation, so two requests cannot both pass the check.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`faucet:${p.organisationId}`}))`;
          const last = await tx.sandboxFaucetGrant.findFirst({
            where: {
              organisationId: p.organisationId,
              createdAt: { gt: new Date(c.now.getTime() - FAUCET_EVERY_MS) },
              OR: [{ usdc: { gt: 0 } }, { eurc: { gt: 0 } }],
            },
            orderBy: { createdAt: "desc" },
          });
          if (last) {
            const next = new Date(last.createdAt.getTime() + FAUCET_EVERY_MS);
            throw new ApiError(
              429,
              "RATE_LIMITED",
              `The faucet sends once per organisation every 24 hours; next at ${next.toISOString()}.`,
              null,
              { nextAvailableAt: next.toISOString() },
              { "Retry-After": String(Math.ceil((next.getTime() - c.now.getTime()) / 1000)) },
            );
          }
          // The daily total across every organisation, so a burst of sign-ups cannot drain the
          // faucet wallet. A global lock keeps two grants from both passing the check.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('faucet:daily'))`;
          const dayAgo = new Date(c.now.getTime() - FAUCET_EVERY_MS);
          const today = await tx.sandboxFaucetGrant.findMany({
            where: { createdAt: { gt: dayAgo } },
            select: { usdc: true, createdAt: true },
            orderBy: { createdAt: "asc" },
          });
          const sentToday = today.reduce((sum, g) => sum + BigInt(g.usdc.toFixed(0)), 0n);
          if (sentToday + amounts.usdc > amounts.dailyUsdc) {
            // Room comes back as the oldest grants of the last 24 hours age out.
            const next = new Date((today[0]?.createdAt ?? c.now).getTime() + FAUCET_EVERY_MS);
            throw new ApiError(
              503,
              "FAUCET_EMPTY",
              `The sandbox faucet has sent its daily total of test USDC; try again after ${next.toISOString()}, or use faucet.circle.com.`,
              null,
              { nextAvailableAt: next.toISOString() },
              {
                "Retry-After": String(
                  Math.max(1, Math.ceil((next.getTime() - c.now.getTime()) / 1000)),
                ),
              },
            );
          }
          const balances = await chain.faucetBalances();
          seen.balances = balances;
          if (balances.usdc < amounts.usdc) {
            throw new ApiError(
              503,
              "FAUCET_EMPTY",
              `The sandbox faucet holds ${whole(balances.usdc)} test USDC, less than one grant of ${whole(amounts.usdc)}. It is topped up by hand: try again later, or get test USDC from faucet.circle.com.`,
            );
          }
          // EURC is only needed to buy USDC (buy_base): sent only when asked for, while the
          // faucet has some.
          const eurc = c.body.eurc === true && balances.eurc >= amounts.eurc ? amounts.eurc : 0n;
          // Pending until its transactions are written below (`txs` empty meanwhile).
          const grant = await tx.sandboxFaucetGrant.create({
            data: {
              organisationId: p.organisationId,
              wallet,
              usdc: amounts.usdc.toString(),
              eurc: eurc.toString(),
              txs: [],
              createdAt: c.now,
            },
          });
          return { grant, eurc };
        },
        { timeout: 20_000, maxWait: 5_000 },
      );
      let grant: Awaited<typeof step1>["grant"];
      let eurc: bigint;
      try {
        ({ grant, eurc } = await step1);
      } catch (e) {
        // Refused (rate limit, daily total, or a wallet that cannot cover a grant): alert if
        // the balances read show the wallet low.
        if (seen.balances) await alertIfLow(seen.balances);
        throw e;
      }

      // Step 2, no transaction held: send, then write what went out on the grant.
      const to = wallet as Address;
      let usdcTx: Hex;
      try {
        usdcTx = await chain.faucetSend("USDC", to, amounts.usdc);
      } catch (e) {
        await alertIfLow(seen.balances!);
        // Nothing was confirmed: the grant is marked failed (zero amounts, so it no longer
        // counts toward the 24-hour rule or the daily total) and the client may try again.
        // A send that reached the chain but whose receipt never came back is counted as failed
        // too; the faucet then sends at most one grant too many, in test tokens.
        await c.db.sandboxFaucetGrant.update({
          where: { id: grant.id },
          data: { usdc: "0", eurc: "0" },
        });
        throw new ApiError(
          422,
          "TRANSACTION_FAILED",
          `The faucet's transfer failed: ${safeError(e).message}. No grant was counted; retry with a new Idempotency-Key.`,
        );
      }
      const submitted: Hex[] = [usdcTx];
      let eurcSent = eurc;
      if (eurc > 0n) {
        try {
          submitted.push(await chain.faucetSend("EURC", to, eurc));
        } catch (e) {
          // The USDC went: the grant stands, without EURC. Asking again within 24 hours is
          // refused, so EURC then comes from faucet.circle.com.
          c.req.log.warn({ error: safeError(e).message }, "faucet EURC transfer failed");
          eurcSent = 0n;
        }
      }
      // If this write fails, the grant still counts (step 1 committed it), so a retry is
      // refused instead of sending again.
      await c.db.sandboxFaucetGrant.update({
        where: { id: grant.id },
        data: { eurc: eurcSent.toString(), txs: submitted },
      });
      await audit(c.db, p, "sandbox.faucet", `customer:${customer.id}`, {
        after: { wallet, usdc: amounts.usdc.toString(), eurc: eurcSent.toString(), submitted },
      });
      // What the wallet holds after this grant, as read before it, less what went out.
      const before = seen.balances!;
      await alertIfLow({ usdc: before.usdc - amounts.usdc, eurc: before.eurc - eurcSent });
      return {
        status: 201,
        body: {
          wallet,
          usdc: amounts.usdc.toString(),
          eurc: eurcSent.toString(),
          submitted,
          nextAvailableAt: new Date(grant.createdAt.getTime() + FAUCET_EVERY_MS).toISOString(),
        },
      };
    },
    // The faucet runs its own transactions around the on-chain sends (see step 1).
    { transaction: false },
  );

  r.op<{ payout?: string }>(
    "activateSandboxPartner",
    { kind: "principal", scope: "admin" },
    async (c) => {
      if (!allowed) throw notHere();
      if (!d.chain) throw noChain();
      if (!d.chain.activatePartner) {
        throw new ApiError(
          422,
          "NOT_AVAILABLE_IN_MODE",
          "Activating a payout address needs FeeRouter's admin role on the sandbox contracts (SANDBOX_PARTNER_ADMIN_PRIVATE_KEY), which this API does not hold. Quote with markupBps 0 meanwhile.",
        );
      }
      const p = c.principal;
      const org = await c.db.organisation.findUniqueOrThrow({ where: { id: p.organisationId } });
      const payout = (c.body.payout ? getAddress(c.body.payout) : d.chain.faucetAddress) as Address;
      let tx: Hex;
      try {
        tx = await d.chain.activatePartner(org.partnerId as Hex, payout);
      } catch (e) {
        throw new ApiError(
          422,
          "TRANSACTION_FAILED",
          `The chain refused FeeRouter.setPartner: ${safeError(e).message}.`,
        );
      }
      await audit(c.db, p, "sandbox.partner_activated", `organisation:${org.id}`, {
        after: { partnerId: org.partnerId, payout, shareBps: 0, tx },
      });
      return {
        status: 200,
        body: { partnerId: org.partnerId, payout, active: true, submitted: [tx] },
      };
    },
  );

  r.op<{ to: AdvanceTarget }, { id: string }>(
    "advanceLock",
    { kind: "principal", scope: "lock" },
    async (c) => {
      if (!allowed) throw notHere();
      if (!d.chain) throw noChain();
      if (!d.chain.advanceMaturity) {
        throw new ApiError(
          422,
          "NOT_AVAILABLE_IN_MODE",
          "Time travel needs the sandbox's own contracts (CERTA_DEPLOYMENT=sandbox).",
        );
      }
      const p = c.principal;
      const { a, q, m: indexed } = await loadLock(c.db, p, c.params.id);
      if (a.status !== "active") {
        throw wrongState(`Only an active lock can time travel; this one is ${a.status}.`);
      }
      // Confirmed from its managed receipt but not indexed yet: wait for the mirror row.
      const m = await mirrorFor(c.db, a, indexed, d.mirrorWaitMs);
      // Window locks (2026-12-04) move their window with their maturity: sandbox-window.ts.
      if (m.kind === "window") {
        const chain = { ...d.chain, advanceMaturity: d.chain.advanceMaturity };
        return advanceWindowLock(c.db, chain, p, c.body.to, { a, q, m });
      }
      if (c.body.to === "window_start" || c.body.to === "mid_window") {
        throw wrongState(
          "Only a window lock has a window to travel to; use maturity or grace_end.",
        );
      }
      const now = await d.chain.time();
      const createdAt = BigInt(Math.floor(m.openedAt.getTime() / 1000));
      const target = c.body.to === "maturity" ? now : now - (await d.chain.graceFor(createdAt));
      const current = BigInt(Math.floor(a.maturity.getTime() / 1000));
      if (target >= current) {
        throw wrongState(
          c.body.to === "maturity"
            ? "This lock has already matured."
            : "This lock is already past its default grace.",
        );
      }
      const tx = await d.chain.advanceMaturity(BigInt(m.onchainId.toFixed()), target);
      const maturity = new Date(Number(target) * 1000);
      // The indexer writes the same on MaturityAdvanced; written here too so the answer, and a
      // settle straight after, already see it.
      const updated = await c.db.apiLock.update({ where: { id: a.id }, data: { maturity } });
      const mirror = await c.db.lock.update({ where: { id: m.id }, data: { maturity } });
      await audit(c.db, p, "sandbox.time_travel", `api_lock:${a.id}`, {
        before: { maturity: a.maturity.toISOString() },
        after: { maturity: maturity.toISOString(), to: c.body.to, tx },
      });
      return {
        status: 200,
        body: { ...lockView(updated, q, mirror, m.chainId), transactions: [], submitted: [tx] },
      };
    },
  );

  r.op<{ type: "rate_move"; bps: number; durationSeconds?: number }>(
    "createScenario",
    { kind: "principal", scope: "lock" },
    async (c) => {
      if (!allowed) throw notHere();
      const p = c.principal;
      const s = await c.db.sandboxScenario.create({
        data: {
          organisationId: p.organisationId,
          type: c.body.type,
          bps: c.body.bps,
          expiresAt: new Date(c.now.getTime() + (c.body.durationSeconds ?? 3600) * 1000),
          createdAt: c.now,
        },
      });
      await audit(c.db, p, "sandbox.scenario", `sandbox_scenario:${s.id}`, {
        after: { type: s.type, bps: s.bps, expiresAt: s.expiresAt.toISOString() },
      });
      return { status: 201, body: scenarioView(s) };
    },
  );

  r.op<unknown, { id: string }>("expireQuote", { kind: "principal", scope: "quote" }, async (c) => {
    if (!allowed) throw notHere();
    const p: Principal = c.principal;
    const row = await c.db.quote.findFirst({
      where: { id: c.params.id, organisationId: p.organisationId, mode: p.mode, ...ownCustomer(p) },
    });
    if (!row) throw notFound("quote");
    if (await c.db.apiLock.findUnique({ where: { quoteId: row.id } })) {
      throw new ApiError(409, "QUOTE_USED", "That quote was already accepted.");
    }
    if (row.expiry > c.now) {
      await c.db.sandboxScenario.create({
        data: {
          organisationId: p.organisationId,
          type: "quote_expiry",
          quoteId: row.id,
          expiresAt: c.now,
          createdAt: c.now,
        },
      });
    }
    const stored = (await new PrismaQuoteStore(c.db).get(row.id))!;
    const signer = d.quoting?.engine.signer.address ?? "0x0000000000000000000000000000000000000000";
    return {
      status: 200,
      body: quoteView({ ...stored, createdAt: row.createdAt }, "expired", signer),
    };
  });
}
