import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { SimClock, createAdapters } from "@certa/adapters";
import { loadConfig } from "@certa/config";
import { createDb, type PrismaClient } from "@certa/db";
import { MemoryParamsStore, defaultParams } from "@certa/quoting";
import { mul, parseWad } from "@certa/pricing-model";
import {
  DAY_MS,
  QUOTE_EXPIRY_MARGIN_MS,
  expireQuotes,
  markDeposits,
  sendMaturing,
  settleMatured,
  settleState,
  type KeeperChain,
  type Log,
} from "./jobs.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;
const config = loadConfig(
  { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" },
  { localDeploymentsFile: null },
);
const T0 = new Date("2026-12-03T10:00:00.000Z");
const WALLET = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";
// Anvil's public test key 0; never holds value.
const PRICER = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const N = 1_000_000_000n; // $1,000
const SPOT = parseWad("0.918"); // the mock feeds' rate
const log: Log & { lines: string[] } = {
  lines: [],
  info(_o, m) {
    this.lines.push(m);
  },
  warn(_o, m) {
    this.lines.push(m);
  },
  error(_o, m) {
    this.lines.push(m);
  },
};

describe.skipIf(!url)("keeper jobs", { timeout: 60_000 }, () => {
  let db: PrismaClient;
  let orgId: string;
  let customerId: string;
  // Mirror rows of these tests live on their own chain id, apart from other suites'.
  const chainId = 900_000 + Math.floor(Math.random() * 99_999);

  beforeAll(async () => {
    db = createDb(url!);
    const org = await db.organisation.create({
      data: {
        name: "Keeper test",
        mode: "test",
        partnerId: `0x${randomBytes(32).toString("hex")}`,
      },
    });
    orgId = org.id;
    const c = await db.customer.create({
      data: { organisationId: orgId, mode: "test", name: "Acme", country: "DE", wallets: [WALLET] },
    });
    customerId = c.id;
  });
  afterAll(() => db.$disconnect());

  const nonce = () => BigInt(`0x${randomBytes(31).toString("hex")}`);

  async function quote(
    o: { expiry?: Date; maturity?: Date; receive?: bigint; deposit?: bigint } = {},
  ) {
    const digest = `0x${randomBytes(32).toString("hex")}` as Hex;
    return db.quote.create({
      data: {
        id: randomUUID(),
        apiKeyHash: "x",
        pair: "USDC/EURC",
        side: "sell_base",
        customer: WALLET,
        receiver: WALLET,
        usdcNotional: N.toString(),
        deliverAmount: N.toString(),
        receiveAmount: (o.receive ?? mul(N, SPOT, "floor")).toString(),
        rate: SPOT.toString(),
        fee: "3000000",
        partnerMarkup: "0",
        deposit: (o.deposit ?? 50_000_000n).toString(),
        maturity: o.maturity ?? new Date(T0.getTime() + 7 * DAY_MS),
        expiry: o.expiry ?? new Date(T0.getTime() + 30_000),
        nonce: nonce().toString(),
        partnerId: `0x${"0".repeat(64)}`,
        components: {},
        paramsVersion: 0,
        digest,
        signature: await PRICER.sign({ hash: digest }),
        organisationId: orgId,
        customerId,
        mode: "test",
      },
    });
  }

  async function mirror(o: { maturity: Date; status?: string; chain?: number }) {
    return db.lock.create({
      data: {
        chainId: o.chain ?? chainId,
        onchainId: String(Math.floor(Math.random() * 1e12)),
        customer: WALLET,
        receiver: WALLET,
        pair: "USDC/EURC",
        side: "sell_base",
        status: o.status ?? "active",
        usdcNotional: N.toString(),
        deliverAmount: N.toString(),
        receiveAmount: mul(N, SPOT, "floor").toString(),
        rate: SPOT.toString(),
        deposit: "50000000",
        reserve: "1",
        fee: "3000000",
        partnerMarkup: "0",
        partnerId: `0x${"0".repeat(64)}`,
        openedAt: T0,
        maturity: o.maturity,
        createTx: `0x${"cd".repeat(32)}`,
      },
    });
  }

  async function apiLock(
    q: { id: string; maturity: Date; usdcNotional: { toFixed(): string } },
    status: string,
    lockId?: string,
  ) {
    return db.apiLock.create({
      data: {
        organisationId: orgId,
        mode: "test",
        quoteId: q.id,
        customerId,
        usdcNotional: q.usdcNotional.toFixed(),
        maturity: q.maturity,
        execution: "unsigned",
        status,
        lockId,
      },
    });
  }

  const events = async (type: string) =>
    (
      await db.event.findMany({
        where: { organisationId: orgId, type },
        orderBy: { createdAt: "asc" },
      })
    ).map((e) => e.data as { id: string; status: string; signature?: { signer: string } });

  describe("quote.expired", () => {
    it("expires an accepted quote that never reached the chain, once", async () => {
      const q = await quote();
      const a = await apiLock(q, "pending");
      const used = new Set<bigint>();
      const chain = { quoteNonceUsed: async (n: bigint) => used.has(n) };

      // Inside the margin: the transaction could still be in flight or not yet indexed.
      const early = new Date(q.expiry.getTime() + QUOTE_EXPIRY_MARGIN_MS - 1);
      expect(await expireQuotes(db, chain, early, orgId)).toBe(0);

      const late = new Date(q.expiry.getTime() + QUOTE_EXPIRY_MARGIN_MS);
      expect(await expireQuotes(db, chain, late, orgId)).toBe(1);
      expect(await expireQuotes(db, chain, late, orgId)).toBe(0);
      expect((await db.apiLock.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("expired");
      const ev = (await events("quote.expired")).filter((d) => d.id === q.id);
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({ id: q.id, status: "expired", customerId });
      expect(ev[0]!.signature!.signer).toBe(PRICER.address);
    });

    it("leaves a lock the chain has but the indexer has not linked yet", async () => {
      const q = await quote();
      const a = await apiLock(q, "pending");
      const chain = { quoteNonceUsed: async (n: bigint) => n === BigInt(q.nonce.toFixed()) };
      const late = new Date(q.expiry.getTime() + DAY_MS);
      await expireQuotes(db, chain, late, orgId);
      expect((await db.apiLock.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("pending");
    });
  });

  describe("quote.expired paging", () => {
    it("reaches expired quotes behind pending locks that stay pending", async () => {
      // Two locks the chain has (nonce used, not linked yet) sit in front; a third expired.
      const stuck = [await quote(), await quote()];
      for (const q of stuck) await apiLock(q, "pending");
      const q = await quote();
      const a = await apiLock(q, "pending");
      const used = new Set(stuck.map((s) => BigInt(s.nonce.toFixed())));
      const chain = { quoteNonceUsed: async (n: bigint) => used.has(n) };
      const late = new Date(q.expiry.getTime() + DAY_MS);
      await expireQuotes(db, chain, late, orgId, { pageSize: 1 });
      expect((await db.apiLock.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("expired");
    });
  });

  describe("lock.maturing", () => {
    it("sends 3 days and 1 day before maturity, each once", async () => {
      const maturity = new Date(T0.getTime() + 10 * DAY_MS);
      const q = await quote({ maturity });
      const m = await mirror({ maturity });
      const a = await apiLock(q, "active", m.id);
      const at = (msBefore: number) => new Date(maturity.getTime() - msBefore);
      const mine = async () => (await events("lock.maturing")).filter((d) => d.id === a.id);

      expect(await sendMaturing(db, chainId, at(4 * DAY_MS), orgId)).toBe(0);
      await sendMaturing(db, chainId, at(3 * DAY_MS), orgId);
      await sendMaturing(db, chainId, at(2 * DAY_MS), orgId);
      expect(await mine()).toHaveLength(1);
      await sendMaturing(db, chainId, at(DAY_MS - 1), orgId);
      await sendMaturing(db, chainId, at(1_000), orgId);
      expect(await mine()).toHaveLength(2);
      expect((await db.apiLock.findUniqueOrThrow({ where: { id: a.id } })).maturingSent).toEqual([
        "3d",
        "1d",
      ]);
      expect((await mine())[0]).toMatchObject({
        status: "active",
        maturity: maturity.toISOString(),
      });
    });

    it("sends one notice, not two, for a lock first seen inside both windows", async () => {
      const maturity = new Date(T0.getTime() + 20 * DAY_MS);
      const q = await quote({ maturity });
      const m = await mirror({ maturity });
      const a = await apiLock(q, "active", m.id);
      await sendMaturing(db, chainId, new Date(maturity.getTime() - 3_600_000), orgId);
      await sendMaturing(db, chainId, new Date(maturity.getTime() - 1_800_000), orgId);
      expect((await events("lock.maturing")).filter((d) => d.id === a.id)).toHaveLength(1);
    });

    it("reaches every due lock in one pass, past one page of them", async () => {
      const maturity = new Date(T0.getTime() + 50 * DAY_MS);
      const mine: string[] = [];
      for (let i = 0; i < 5; i++) {
        const q = await quote({ maturity });
        const m = await mirror({ maturity });
        mine.push((await apiLock(q, "active", m.id)).id);
      }
      const at = new Date(maturity.getTime() - 2 * DAY_MS);
      expect(await sendMaturing(db, chainId, at, orgId, { pageSize: 2 })).toBeGreaterThanOrEqual(5);
      const sent = (await events("lock.maturing")).map((d) => d.id);
      for (const id of mine) expect(sent.filter((s) => s === id)).toHaveLength(1);
      // Already notified: a second pass finds nothing left to send.
      expect(await sendMaturing(db, chainId, at, orgId, { pageSize: 2 })).toBe(0);
    });
  });

  describe("deposit.low", () => {
    // The mock feeds read 0.918 at the clock's start, then move.
    const clock = new SimClock(T0);
    const { priceFeeds } = createAdapters(config, {
      clock,
      scenario: ["USDC/EURC -2% at hour 1", "USDC/EURC +4% at hour 2"],
    });
    const mark = {
      config,
      clock,
      priceFeeds,
      params: new MemoryParamsStore(defaultParams(config)),
    };
    const maturity = new Date(T0.getTime() + 30 * DAY_MS);

    it("fires at 80% of the deposit, once, and again only after re-arming below 60%", async () => {
      // 1% worse than spot for the customer: against the 30-day forward (a little under spot,
      // as EUR rates are below USD rates) a loss of about $9 on $1,000.
      const worse = mul(N, SPOT, "floor") - mul(N, SPOT, "floor") / 100n;
      const q = await quote({ maturity, receive: worse, deposit: 10_000_000n });
      const m = await mirror({ maturity });
      const a = await apiLock(q, "active", m.id);
      const mine = async () => (await events("deposit.low")).filter((d) => d.id === a.id);

      // $10 deposit: a ~$9 loss is over 80%.
      expect((await markDeposits(db, mark, chainId, T0, log, orgId)).fired).toBe(1);
      expect((await markDeposits(db, mark, chainId, T0, log, orgId)).fired).toBe(0);
      expect(await mine()).toHaveLength(1);

      // EURC per USDC falls 2%: the lock is now in the customer's favour, below 60%, so the
      // alarm re-arms, without an event. Then it rises 4%: past 80% again, a second event.
      const hour = (h: number) => new Date(T0.getTime() + h * 3_600_000);
      clock.advance(3_600_000);
      expect((await markDeposits(db, mark, chainId, hour(1), log, orgId)).rearmed).toBe(1);
      expect((await db.apiLock.findUniqueOrThrow({ where: { id: a.id } })).depositLowArmed).toBe(
        true,
      );
      clock.advance(3_600_000);
      expect((await markDeposits(db, mark, chainId, hour(2), log, orgId)).fired).toBe(1);
      expect(await mine()).toHaveLength(2);
    });

    it("skips a pass when the price cannot be read, without failing", async () => {
      const stale = new SimClock(T0);
      const feeds = createAdapters(config, {
        clock: stale,
        scenario: ["feed chainlink stale at minute 1"],
      }).priceFeeds;
      stale.advance(DAY_MS); // one feed now a day old
      const r = await markDeposits(
        db,
        { ...mark, clock: stale, priceFeeds: feeds },
        chainId,
        T0,
        log,
        orgId,
      );
      expect(r.fired).toBe(0);
      expect(r.skipped).toBeGreaterThan(0);
    });

    it("marks every open lock in one pass, past one page of them", async () => {
      const flat = new SimClock(T0);
      const feeds = createAdapters(config, { clock: flat, scenario: [] }).priceFeeds;
      const at = { config, clock: flat, priceFeeds: feeds, params: mark.params };
      const worse = mul(N, SPOT, "floor") - mul(N, SPOT, "floor") / 100n;
      const mine: string[] = [];
      for (let i = 0; i < 5; i++) {
        const q = await quote({ maturity, receive: worse, deposit: 10_000_000n });
        const m = await mirror({ maturity });
        mine.push((await apiLock(q, "active", m.id)).id);
      }
      const r = await markDeposits(db, at, chainId, T0, log, orgId, { pageSize: 2 });
      expect(r.fired).toBeGreaterThanOrEqual(5);
      const fired = (await events("deposit.low")).map((d) => d.id);
      for (const id of mine) expect(fired.filter((f) => f === id)).toHaveLength(1);
    });
  });

  describe("deposit.low under a sandbox rate move (decision X8)", () => {
    it("marks the organisation's locks at the moved market", async () => {
      const flat = new SimClock(T0);
      const feeds = createAdapters(config, { clock: flat, scenario: [] }).priceFeeds;
      const moved = {
        ...{ config, clock: flat, priceFeeds: feeds },
        params: new MemoryParamsStore(defaultParams(config)),
      };
      const maturity = new Date(T0.getTime() + 30 * DAY_MS);
      const q = await quote({ maturity, receive: mul(N, SPOT, "floor"), deposit: 10_000_000n });
      const m = await mirror({ maturity });
      const a = await apiLock(q, "active", m.id);
      const mine = async () => (await events("deposit.low")).filter((d) => d.id === a.id);

      // At the market, a lock at spot loses the customer far less than 80% of $10.
      await markDeposits(db, moved, chainId, T0, log, orgId);
      expect(await mine()).toHaveLength(0);

      // The market pays 2% more EURC for this organisation only: about $20 lost on $1,000.
      await db.sandboxScenario.create({
        data: {
          organisationId: orgId,
          type: "rate_move",
          bps: 200,
          expiresAt: new Date(T0.getTime() + 3_600_000),
          createdAt: T0,
        },
      });
      await markDeposits(db, moved, chainId, T0, log, orgId);
      expect(await mine()).toHaveLength(1);
    });
  });

  describe("settlement at maturity", () => {
    // Its own chain id: the other tests' mirror locks have matured by this test's clock.
    const settleChainId = chainId + 100_000;

    function fakeChain(o: {
      settles: Set<bigint>;
      defaultAt: Map<bigint, number>;
      now: number;
      chainId?: number;
      fails?: Error;
    }) {
      const sent: string[] = [];
      const tried: bigint[] = [];
      const chain: KeeperChain = {
        chainId: o.chainId ?? settleChainId,
        quoteNonceUsed: async () => false,
        trySettle: async (id) => {
          tried.push(id);
          if (o.fails) throw o.fails;
          if (o.settles.has(id)) {
            sent.push(`settle:${id}`);
            return { sent: "0x01" };
          }
          return { refused: "ERC20InsufficientAllowance" };
        },
        defaultableAt: async (id) => o.defaultAt.get(id) ?? Number.MAX_SAFE_INTEGER,
        settleDefault: async (id) => {
          sent.push(`default:${id}`);
          return "0x02";
        },
        chainTime: async () => o.now,
      };
      return { chain, sent, tried };
    }
    const id = (l: { onchainId: { toFixed(): string } }) => BigInt(l.onchainId.toFixed());

    it("settles what it can, waits through grace, then defaults outside production", async () => {
      const now = new Date(T0.getTime() + 40 * DAY_MS);
      const nowS = Math.floor(now.getTime() / 1000);
      const matured = new Date(now.getTime() - DAY_MS);
      const ready = await mirror({ maturity: matured, chain: settleChainId });
      const inGrace = await mirror({ maturity: matured, chain: settleChainId });
      const pastGrace = await mirror({ maturity: matured, chain: settleChainId });
      const future = await mirror({
        maturity: new Date(now.getTime() + DAY_MS),
        chain: settleChainId,
      });
      const opts = {
        settles: new Set([id(ready)]),
        defaultAt: new Map([
          [id(inGrace), nowS + 3_600],
          [id(pastGrace), nowS - 1],
        ]),
        now: nowS,
      };

      const prod = fakeChain(opts);
      const p = await settleMatured(db, prod.chain, "production", now, log);
      expect(p).toEqual({ settled: 1, defaulted: 0, waiting: 1, needsPerson: 1 });
      expect(prod.sent).toEqual([`settle:${id(ready)}`]);

      const sandbox = fakeChain(opts);
      const s = await settleMatured(db, sandbox.chain, "sandbox", now, log);
      expect(s).toEqual({ settled: 1, defaulted: 1, waiting: 1, needsPerson: 0 });
      expect(sandbox.sent).toContain(`default:${id(pastGrace)}`);
      expect(sandbox.sent.some((x) => x.endsWith(`:${id(future)}`))).toBe(false);
    });

    it("reaches a newer matured lock however many older ones cannot settle", async () => {
      // In production, locks past grace wait for a person and stay active; locks in grace
      // whose customer cannot pay are retried. Both mature first, and outnumber one pass.
      const ownChain = settleChainId + 1_000 + Math.floor(Math.random() * 1_000);
      const now = new Date(T0.getTime() + 40 * DAY_MS);
      const nowS = Math.floor(now.getTime() / 1000);
      const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
      const stuck = [];
      for (let i = 0; i < 4; i++)
        stuck.push(await mirror({ maturity: minutesAgo(100 - i), chain: ownChain }));
      const inGrace = [];
      for (let i = 0; i < 2; i++)
        inGrace.push(await mirror({ maturity: minutesAgo(50 - i), chain: ownChain }));
      const ready = await mirror({ maturity: minutesAgo(1), chain: ownChain });
      const opts = {
        chainId: ownChain,
        settles: new Set([id(ready)]),
        defaultAt: new Map([
          ...stuck.map((l) => [id(l), nowS - 1] as [bigint, number]),
          ...inGrace.map((l) => [id(l), nowS + 3_600] as [bigint, number]),
        ]),
        now: nowS,
      };
      const prod = fakeChain(opts);
      const state = settleState();
      const pass = () =>
        settleMatured(db, prod.chain, "production", now, log, { pageSize: 2, maxTries: 3, state });

      expect(await pass()).toEqual({ settled: 0, defaulted: 0, waiting: 0, needsPerson: 3 });
      expect(await pass()).toEqual({ settled: 0, defaulted: 0, waiting: 2, needsPerson: 1 });
      expect(await pass()).toEqual({ settled: 1, defaulted: 0, waiting: 0, needsPerson: 0 });
      expect(prod.sent).toEqual([`settle:${id(ready)}`]);
      // Each lock was tried once in the cycle, oldest first.
      expect(prod.tried).toEqual([...stuck, ...inGrace, ready].map(id));

      // The next cycle leaves out the locks waiting for a person; the others are retried.
      prod.tried.length = 0;
      expect(await pass()).toEqual({ settled: 1, defaulted: 0, waiting: 2, needsPerson: 0 });
      expect(prod.tried).toEqual([...inGrace, ready].map(id));
      // After the recheck interval they are tried again (the customer may since have paid).
      const later = new Date(now.getTime() + 2 * 3_600_000);
      prod.tried.length = 0;
      await settleMatured(db, prod.chain, "production", later, log, {
        pageSize: 2,
        maxTries: 3,
        state,
      });
      expect(prod.tried).toEqual(stuck.slice(0, 3).map(id));
    });

    it("still defaults after grace outside production when paging", async () => {
      const ownChain = settleChainId + 2_000 + Math.floor(Math.random() * 1_000);
      const now = new Date(T0.getTime() + 40 * DAY_MS);
      const nowS = Math.floor(now.getTime() / 1000);
      const locks = [];
      for (let i = 0; i < 5; i++) {
        locks.push(
          await mirror({ maturity: new Date(now.getTime() - (10 - i) * 60_000), chain: ownChain }),
        );
      }
      const sandbox = fakeChain({
        chainId: ownChain,
        settles: new Set(),
        defaultAt: new Map(locks.map((l) => [id(l), nowS - 1] as [bigint, number])),
        now: nowS,
      });
      const state = settleState();
      const totals = { settled: 0, defaulted: 0, waiting: 0, needsPerson: 0 };
      for (let i = 0; i < 3; i++) {
        const r = await settleMatured(db, sandbox.chain, "sandbox", now, log, {
          pageSize: 2,
          maxTries: 2,
          state,
        });
        for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += r[k];
      }
      expect(totals).toEqual({ settled: 0, defaulted: 5, waiting: 0, needsPerson: 0 });
      expect(sandbox.sent).toEqual(locks.map((l) => `default:${id(l)}`));
    });

    it("logs a failed lock without the RPC URL, which can carry a provider key", async () => {
      const ownChain = settleChainId + 3_000 + Math.floor(Math.random() * 1_000);
      const now = new Date(T0.getTime() + 40 * DAY_MS);
      await mirror({ maturity: new Date(now.getTime() - DAY_MS), chain: ownChain });
      const objects: object[] = [];
      const capture: Log = {
        info: (o) => objects.push(o),
        warn: (o) => objects.push(o),
        error: (o) => objects.push(o),
      };
      const failing = fakeChain({
        chainId: ownChain,
        settles: new Set(),
        defaultAt: new Map(),
        now: Math.floor(now.getTime() / 1000),
        fails: new Error("HTTP request failed.\n\nURL: https://arc.example.com/v2/s3cr3t-key"),
      });
      await settleMatured(db, failing.chain, "sandbox", now, capture);
      expect(objects).toHaveLength(1);
      expect(JSON.stringify(objects)).not.toContain("s3cr3t");
      expect(objects[0]).toMatchObject({ err: { message: "HTTP request failed.\n\nURL: <url>" } });
    });
  });
});
