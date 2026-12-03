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
import { loadLock, lockView } from "./locks.js";
import { customerOf, ownCustomer, quoteView, type QuotingDeps } from "./quotes.js";
import type { V1Router } from "./router.js";

/**
 * What the faucet sends (decision X6, lowered 2026-12-03 to spend fewer testnet tokens): 15
 * test USDC per grant (the Quickstart's 10 USDC lock, its deposit and fee), EURC only when asked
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
}

const notHere = () =>
  new ApiError(
    422,
    "NOT_AVAILABLE_IN_MODE",
    "Sandbox tools exist only in the sandbox (Arc testnet), never with real money.",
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
      const { grant, eurc } = await (c.db as PrismaClient).$transaction(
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
          if (balances.usdc < amounts.usdc) {
            throw new ApiError(
              503,
              "FAUCET_EMPTY",
              "The sandbox faucet is out of test USDC. We top it up by hand; try again later, or use faucet.circle.com.",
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

      // Step 2, no transaction held: send, then write what went out on the grant.
      const to = wallet as Address;
      let usdcTx: Hex;
      try {
        usdcTx = await chain.faucetSend("USDC", to, amounts.usdc);
      } catch (e) {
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

  r.op<{ to: "maturity" | "grace_end" }, { id: string }>(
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
      const { a, q, m } = await loadLock(c.db, p, c.params.id);
      if (a.status !== "active" || !m) {
        throw wrongState(`Only an active lock can time travel; this one is ${a.status}.`);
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
