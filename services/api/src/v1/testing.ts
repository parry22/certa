/**
 * Test harness for /v1: the API on the local Postgres with a mock quote engine, a captured
 * mailbox and helpers to sign in, make an organisation and get an API key.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { SignJWT, createLocalJWKSet, type JWK } from "jose";
import { decodeFunctionData, type Address, type Hex } from "viem";
import { expect } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { loadConfig, type CertaConfig } from "@certa/config";
import {
  MemoryMarketState,
  MockVenue,
  SimClock,
  SimMarket,
  SimPriceFeed,
  SimVenue,
  simVenueFundingBps,
  createAdapters,
  decimalToWad,
  type EmailMessage,
} from "@certa/adapters";
import { parseMoney } from "@certa/money";
import { createDb, type PrismaClient } from "@certa/db";
import { specValidator } from "@certa/api-spec";
import {
  GoogleIdTokens,
  LOCAL_ENCRYPTION_KEY,
  MemoryRequestLimiter,
  SecretBox,
  type RequestLimiter,
} from "@certa/platform";
import {
  MemoryParamsStore,
  MemoryRateLimiter,
  MemoryRiskReader,
  createSigner,
  createWindowCancelSigner,
  defaultParams,
} from "@certa/quoting";
import { buildApi } from "../app.js";
import type { QuotingDeps } from "./quotes.js";
import type { HedgeRunnerDeps } from "../hedge-rules/runner.js";
import { LOCK_ABI, WINDOW_LOCK_ABI, type LockChain, type TxCall } from "./locks.js";
import {
  DEFAULT_FAUCET_FLOORS,
  memoryAlertGate,
  type FaucetAlerts,
  type SandboxChain,
} from "./sandbox.js";

const spec = specValidator();

/** Check a response against the spec, as the contract tests do; returns the parsed body. */
export function conforms(opId: string, res: LightMyRequestResponse) {
  const body = res.body === "" ? undefined : res.json();
  expect(spec.response(opId, res.statusCode, body), `${opId} ${res.statusCode}`).toEqual([]);
  return body;
}

export const LOCK_MANAGER = "0xC02E072328C2469Dee00E07AF5585E76322bd2b4" as Address;
/** Window locks (2026-12-04): the harness's WindowLockManager and WindowSettlement. */
export const WINDOW_LOCK_MANAGER = "0x00000000000000000000000000000000000057a1" as Address;
export const WINDOW_SETTLEMENT = "0x00000000000000000000000000000000000057a2" as Address;
/** WindowLockManager's ids start above this (as on-chain). */
const WINDOW_ID_OFFSET = 1_000_000_000_000n;
/** The /admin bearer token the harness's API accepts. */
export const ADMIN_TOKEN = "a".repeat(40);
/** The sandbox operator token (SANDBOX_OPS_TOKEN) the harness's API accepts. */
export const OPS_TOKEN = "o".repeat(40);
/** The Google OAuth client id the harness's API accepts ID tokens for. */
export const GOOGLE_CLIENT = "certa-test.apps.googleusercontent.com";
/** A local RSA key standing in for Google's: the harness's API trusts only its public half. */
const googleKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const googleJwk: JWK = {
  ...googleKey.publicKey.export({ format: "jwk" }),
  kid: "test",
  alg: "RS256",
};

/** Anvil's public test key 0; never holds value. */
const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

export interface Harness {
  app: FastifyInstance;
  db: PrismaClient;
  config: CertaConfig;
  clock: SimClock;
  risk: MemoryRiskReader;
  /** The simulated hedging market (fixed EUR/USD 1.08, in memory). */
  market: SimMarket;
  sent: EmailMessage[];
  /** How many more sandbox sign-ups the limiter allows. */
  setSignupsLeft(n: number): void;
  /** Swap the request limiter (to test 429). */
  setLimiter(l: RequestLimiter): void;
  /** Whether FeeRouter treats the partner as active. */
  partners: Set<string>;
  /** What managed execution sent, by wallet key; set `failSends` to make the chain refuse. */
  sends: Array<{ key: string; calls: TxCall[] }>;
  /** `usedNonces`: quote nonces LockManager has seen, from createLock calls sent. */
  chain: LockChain & {
    failSends: boolean;
    usedNonces: Set<bigint>;
    /** Set: managed locks are confirmed from their receipts at this time (the fast path). */
    confirmAt: Date | null;
  };
  /** The sandbox chain: time travel calls and faucet sends are recorded; set the balances. */
  sandbox: SandboxChain & {
    advanced: Array<{ onchainId: bigint; maturity: bigint }>;
    sentFromFaucet: Array<{ token: string; to: string; amount: bigint }>;
    /** FeeRouter.setPartner calls; each also makes the partner active in `partners`. */
    activated: Array<{ partnerId: string; payout: string }>;
    balances: { usdc: bigint; eurc: bigint };
  };
  /** The faucet's low-balance alerts (gate on the SimClock), and what they sent. */
  faucetAlerts: FaucetAlerts & { sent: Array<{ subject: string; text: string }> };
  /** What the keeper's hedge-rule runner gets: the API's own quote engine and lock chain. */
  hedgeRunner: HedgeRunnerDeps;
  post(
    path: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<LightMyRequestResponse>;
  get(path: string, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  del(path: string, headers?: Record<string, string>): Promise<LightMyRequestResponse>;
  signIn(email?: string): Promise<string>;
  /** An ID token as Google would sign it for GOOGLE_CLIENT; `claims` override the defaults. */
  googleIdToken(claims?: Record<string, unknown>): Promise<string>;
  /** A fresh organisation with an API key holding every scope. */
  partner(): Promise<{ cookie: string; orgId: string; key: string; auth: Record<string, string> }>;
  close(): Promise<void>;
}

export function harness(
  opts: {
    quotesPerMinute?: number;
    quoting?: boolean;
    /** Run the API as this environment (default local), e.g. production for sandbox gating. */
    env?: "local" | "production";
    /** false: run without Google sign-in configured (GOOGLE_CLIENT_IDS unset). */
    google?: boolean;
    /** true: quotes are priced on the simulated market (as with sim adapters), not mock feeds. */
    simQuotes?: boolean;
    /**
     * false: magic-link sign-in off, as deployed without CERTA_MAGIC_LINK=1. On by default:
     * `signIn` (and so `partner`) signs in through it.
     */
    magicLink?: boolean;
    /** How long routes wait for the indexer to mirror a lock (default 0: not at all). */
    mirrorWaitMs?: number;
  } = {},
): Harness {
  const url = process.env.DATABASE_URL!;
  const config = loadConfig({ ...process.env, CERTA_ENV: "local" }, { localDeploymentsFile: null });
  const db = createDb(url);
  // The mock feeds are scripted around the SimClock; quotes are priced at its time.
  const clock = new SimClock(new Date());
  const adapters = createAdapters(config, { clock, scenario: [] });
  const sent: EmailMessage[] = [];
  let limiter: RequestLimiter = new MemoryRequestLimiter();
  let signupsLeft = 1_000;
  const risk = new MemoryRiskReader(config);
  const partners = new Set<string>();
  const sends: Array<{ key: string; calls: TxCall[] }> = [];
  const chain: Harness["chain"] = {
    chainId: config.chain.id,
    lockManager: LOCK_MANAGER,
    settlement: "0x00000000000000000000000000000000005e771E",
    windowLockManager: WINDOW_LOCK_MANAGER,
    windowSettlement: WINDOW_SETTLEMENT,
    usdc: config.tokens.USDC.address as Address,
    eurc: config.tokens.EURC.address as Address,
    failSends: false,
    usedNonces: new Set(),
    confirmAt: null,
    async lockCreatedIn(_tx, nonce) {
      if (!chain.confirmAt || !chain.usedNonces.has(nonce)) return null;
      return { onchainId: nonce, confirmedAt: chain.confirmAt };
    },
    async quoteNonceUsed(nonce) {
      return chain.usedNonces.has(nonce);
    },
    async send(key, calls) {
      if (chain.failSends)
        throw Object.assign(new Error("x"), { shortMessage: "execution reverted" });
      sends.push({ key, calls });
      for (const call of calls) {
        const abi = call.to === WINDOW_LOCK_MANAGER ? WINDOW_LOCK_ABI : LOCK_ABI;
        const f = decodeFunctionData({ abi: [...LOCK_ABI, ...WINDOW_LOCK_ABI], data: call.data });
        if (f.functionName === "createLock") {
          const g = decodeFunctionData({ abi, data: call.data });
          if (g.functionName === "createLock") chain.usedNonces.add(g.args[0].nonce);
        }
      }
      return calls.map(
        (_, i) =>
          `0x${String(sends.length).padStart(2, "0")}${String(i).padStart(62, "0")}` as `0x${string}`,
      );
    },
  };
  const fakeHash = (n: number) => `0x${"fa".repeat(31)}${n.toString(16).padStart(2, "0")}` as Hex;
  const sandbox: Harness["sandbox"] = {
    advanced: [],
    sentFromFaucet: [],
    activated: [],
    faucetAddress: "0xfA0Ce7000000000000000000000000000000fA0C" as Address,
    // Every test file shares one database, so the daily total is out of reach unless a test
    // lowers it.
    faucetAmounts: { usdc: 15_000_000n, eurc: 15_000_000n, dailyUsdc: 10n ** 30n },
    async activatePartner(partnerId, payout) {
      sandbox.activated.push({ partnerId, payout });
      partners.add(partnerId);
      return fakeHash(200 + sandbox.activated.length);
    },
    balances: { usdc: 1_000_000_000n, eurc: 1_000_000_000n },
    async time() {
      return BigInt(Math.floor(clock.now().getTime() / 1000));
    },
    async graceFor() {
      return 48n * 3600n;
    },
    async advanceMaturity(onchainId, maturity) {
      sandbox.advanced.push({ onchainId, maturity });
      return fakeHash(sandbox.advanced.length);
    },
    async faucetBalances() {
      return { ...sandbox.balances };
    },
    async faucetSend(token, to, amount) {
      sandbox.sentFromFaucet.push({ token, to, amount });
      sandbox.balances[token === "USDC" ? "usdc" : "eurc"] -= amount;
      return fakeHash(100 + sandbox.sentFromFaucet.length);
    },
  };
  const faucetAlerts: Harness["faucetAlerts"] = {
    floors: { ...DEFAULT_FAUCET_FLOORS },
    gate: memoryAlertGate(() => clock.now().getTime()),
    sent: [],
    async send(subject, text) {
      faucetAlerts.sent.push({ subject, text });
    },
  };
  const market = new SimMarket({
    state: new MemoryMarketState(clock),
    clock,
    reference: { kind: "fixed", eurUsd: decimalToWad("1.08") },
    cacheMs: 0,
  });
  const simFeeds = [
    new SimPriceFeed("sim-primary", market),
    new SimPriceFeed("sim-secondary", market),
  ];
  const quoting: QuotingDeps = {
    engine: {
      config,
      clock,
      priceFeeds: opts.simQuotes ? simFeeds : adapters.priceFeeds,
      venue: opts.simQuotes
        ? new SimVenue(adapters.scenario, simFeeds[0]!, {
            fundingBps: simVenueFundingBps(config.pricing.model),
          })
        : new MockVenue(adapters.scenario, adapters.priceFeeds[0]!, {
            depth: parseMoney("2000000", "USDC"),
          }),
      risk,
      signer: createSigner(KEY, config.chain.id, LOCK_MANAGER, WINDOW_LOCK_MANAGER),
      limiter: new MemoryRateLimiter(opts.quotesPerMinute ?? 10_000),
      params: new MemoryParamsStore(defaultParams(config)),
    },
    windowCancelSigner: createWindowCancelSigner(KEY, config.chain.id, WINDOW_LOCK_MANAGER),
    partnerActive: async (id) => partners.has(id),
  };
  const app = buildApi({
    config: opts.env ? { ...config, env: opts.env } : config,
    adapters: {
      ...adapters,
      email: { send: async (m) => (sent.push(m), { id: String(sent.length) }) },
    },
    checks: {},
    now: () => clock.now(),
    adminToken: ADMIN_TOKEN,
    v1: {
      db,
      limiter: { take: (k, n) => limiter.take(k, n) },
      docsBase: "https://docs.test",
      appUrl: "http://app.test",
      quoting: opts.quoting === false ? null : quoting,
      secretBox: new SecretBox(LOCAL_ENCRYPTION_KEY),
      chain,
      sandbox,
      faucetAlerts,
      corsOrigins: ["https://docs.test"],
      sandboxMarket: {
        market,
        venue: {
          name: "sim-venue",
          feeBps: 2,
          fundingBps: simVenueFundingBps(config.pricing.model),
        },
        tokens: { admin: ADMIN_TOKEN, ops: OPS_TOKEN },
      },
      signups: { take: () => signupsLeft-- > 0 },
      magicLink: opts.magicLink ?? true,
      // Routes answer at once when a lock is not indexed yet (MIRROR_WAIT_MS in production).
      mirrorWaitMs: opts.mirrorWaitMs ?? 0,
      google:
        opts.google === false
          ? null
          : new GoogleIdTokens({
              clientIds: [GOOGLE_CLIENT],
              keys: createLocalJWKSet({ keys: [googleJwk] }),
            }),
    },
  });

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: path,
      payload: body as object,
      headers: { "idempotency-key": randomUUID(), ...headers },
    });
  const get = (path: string, headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: path, headers });

  async function signIn(email = `dev+${randomUUID()}@example.com`): Promise<string> {
    const res = await post("/v1/auth/magic-link", { email });
    expect(res.statusCode).toBe(202);
    const token = /token=([A-Za-z0-9]+)/.exec(sent.at(-1)!.text)![1]!;
    const s = await post("/v1/auth/session", { token });
    expect(s.statusCode).toBe(201);
    return String(s.headers["set-cookie"]).split(";")[0]!;
  }

  function googleIdToken(claims: Record<string, unknown> = {}): Promise<string> {
    const s = Math.floor(clock.now().getTime() / 1000);
    return new SignJWT({
      iss: "https://accounts.google.com",
      aud: GOOGLE_CLIENT,
      sub: randomUUID(),
      email: `dev+${randomUUID()}@example.com`,
      email_verified: true,
      iat: s - 5,
      exp: s + 3_595,
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .sign(googleKey.privateKey);
  }

  async function partner() {
    const cookie = await signIn();
    const org = await post("/v1/organisations", { name: "Test partner" }, { cookie });
    const orgId = org.json().id as string;
    const k = await post(
      "/v1/api-keys",
      { name: "server", scopes: ["read", "quote", "lock", "admin"] },
      { cookie, "weaveos-organisation": orgId },
    );
    const key = k.json().secret as string;
    return { cookie, orgId, key, auth: { authorization: `Bearer ${key}` } };
  }

  return {
    app,
    db,
    config,
    clock,
    risk,
    market,
    sent,
    partners,
    sends,
    chain,
    sandbox,
    faucetAlerts,
    hedgeRunner: {
      db,
      quoting,
      locks: {
        env: "local",
        chain,
        secretBox: new SecretBox(LOCAL_ENCRYPTION_KEY),
        config,
        quoting,
      },
      now: () => clock.now(),
    },
    setSignupsLeft: (n: number) => {
      signupsLeft = n;
    },
    setLimiter: (l) => {
      limiter = l;
    },
    post,
    get,
    del: (path: string, headers: Record<string, string> = {}) =>
      app.inject({ method: "DELETE", url: path, headers }),
    signIn,
    googleIdToken,
    partner,
    async close() {
      await app.close();
      await db.$disconnect();
    },
  };
}

/**
 * What the indexer does when LockCreated arrives: mirror row, link, active. A window quote's
 * lock is a WindowLockManager lock (id above its offset, kind window, the window set).
 */
export async function activateLock(h: Harness, apiLockId: string) {
  const a = await h.db.apiLock.findUniqueOrThrow({ where: { id: apiLockId } });
  const q = await h.db.quote.findUniqueOrThrow({ where: { id: a.quoteId } });
  const n = BigInt(Math.floor(Math.random() * 1e12));
  const onchainId = String(q.windowStart ? WINDOW_ID_OFFSET + 1n + n : n);
  const m = await h.db.lock.create({
    data: {
      chainId: h.config.chain.id,
      onchainId,
      customer: q.customer,
      receiver: q.receiver,
      pair: q.pair,
      side: q.side,
      status: "active",
      usdcNotional: q.usdcNotional,
      deliverAmount: q.deliverAmount,
      receiveAmount: q.receiveAmount,
      rate: q.rate,
      deposit: q.deposit,
      reserve: "1",
      fee: q.fee,
      partnerMarkup: q.partnerMarkup,
      partnerId: q.partnerId,
      openedAt: h.clock.now(),
      maturity: q.maturity,
      createTx: `0x${"cd".repeat(32)}`,
      ...(q.windowStart ? { kind: "window", windowStart: q.windowStart } : {}),
    },
  });
  await h.db.apiLock.update({ where: { id: a.id }, data: { status: "active", lockId: m.id } });
  return { onchainId: BigInt(onchainId), q };
}
