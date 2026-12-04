/**
 * The Postgres stores against the local database (`pnpm infra:up`). Every test runs inside a
 * transaction that is rolled back, so nothing is left in the append-only tables.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "@certa/db";
import { PrismaBufferControl, toScaled } from "./buffers.js";
import { Hedger } from "./hedger.js";
import { BOOK_KEY, Ledger } from "./ledger.js";
import {
  PrismaHedgeStore,
  PrismaLedgerStore,
  PrismaLockSource,
  PrismaPnlDayStore,
  PrismaReconciliationStore,
  PrismaRiskEventStore,
  type Db,
} from "./prisma.js";
import { RiskMonitor, riskOptions } from "./risk-monitor.js";
import { CONFIG, HEDGE_OPTIONS, market, PAIR, RecordingActions, USDC } from "./testing.js";

try {
  process.loadEnvFile("../../.env");
} catch {
  // no .env: the tests skip
}
const url = process.env.DATABASE_URL;
const ROLLBACK = new Error("rollback");

describe.skipIf(!url)("Postgres stores", { timeout: 30_000 }, () => {
  const db = createDb(url ?? "");
  afterAll(() => db.$disconnect());

  /** Runs `fn` in a transaction and always rolls it back. */
  async function inTx(fn: (tx: Db) => Promise<void>) {
    await expect(
      db.$transaction(
        async (tx) => {
          await fn(tx);
          throw ROLLBACK;
        },
        // Prisma's 5 s default flakes when the whole repo's tests run in parallel.
        { timeout: 25_000, maxWait: 10_000 },
      ),
    ).rejects.toBe(ROLLBACK);
  }

  it("mirrors locks, hedges against them and sums fills exactly", async () => {
    await inTx(async (tx) => {
      const chainId = 999_001; // no real chain: keeps the test's rows apart even inside the tx
      const m = market();
      const base = {
        chainId,
        customer: "0x0",
        receiver: "0x0",
        pair: PAIR,
        rate: "918000000000000000",
        deposit: "0",
        reserve: "0",
        partnerMarkup: "0",
        partnerId: "0x0",
        createTx: "0x0",
        openedAt: m.clock.now(),
        maturity: new Date(m.clock.now().getTime() + 86_400_000),
      };
      await tx.lock.createMany({
        data: [
          {
            ...base,
            onchainId: "1",
            side: "sell_base",
            status: "active",
            usdcNotional: (300_000n * USDC).toString(),
            deliverAmount: (300_000n * USDC).toString(),
            receiveAmount: (275_400n * USDC).toString(),
            fee: "300000000",
          },
          {
            ...base,
            onchainId: "2",
            side: "buy_base",
            status: "active",
            usdcNotional: (100_000n * USDC).toString(),
            deliverAmount: (91_800n * USDC).toString(),
            receiveAmount: (100_000n * USDC).toString(),
            fee: "100000000",
          },
          {
            ...base,
            onchainId: "3",
            side: "sell_base",
            status: "settled",
            usdcNotional: "5",
            deliverAmount: "5",
            receiveAmount: "4",
            fee: "0",
            closedAt: m.clock.now(),
          },
        ],
      });
      const locks = new PrismaLockSource(tx, chainId);
      const active = await locks.active(PAIR);
      expect(active.map((l) => [l.key, l.eurcAmount]).sort()).toEqual([
        [`${chainId}:1`, 275_400n * USDC],
        [`${chainId}:2`, 91_800n * USDC],
      ]);
      expect(await locks.all()).toHaveLength(3);

      const store = new PrismaHedgeStore(tx);
      const venue = m.venue({ name: `test-${chainId}` });
      const hedger = new Hedger({
        venues: [venue],
        locks,
        store,
        clock: m.clock,
        options: HEDGE_OPTIONS,
      });
      await hedger.rebalance(PAIR);
      expect(await store.recordedPosition(venue.name, PAIR)).toBe(-200_000n * USDC);
      expect((await venue.getPosition(PAIR)).sizeMinor).toBe(-200_000n * USDC);

      await hedger.snapshot([PAIR], m.clock.now());
      expect((await store.lastPosition(venue.name, PAIR))!.sizeMinor).toBe(-200_000n * USDC);
      const paidAt = new Date("2026-03-02T01:00:00Z");
      await store.saveFunding([{ venue: venue.name, pair: PAIR, amount: -5n, paidAt }]);
      await store.saveFunding([{ venue: venue.name, pair: PAIR, amount: -5n, paidAt }]);
      expect(await tx.fundingPayment.count({ where: { venue: venue.name } })).toBe(1);
    });
  });

  it("opens, adopts and resolves risk events, and posts the ledger once", async () => {
    await inTx(async (tx) => {
      // Events already open in the dev database (a running monitor) are left alone.
      const before = new Set(
        (await tx.riskEvent.findMany({ where: { status: "open" } })).map((e) => e.id),
      );
      const events = new PrismaRiskEventStore(tx);
      const actions = new RecordingActions();
      const monitor = new RiskMonitor({
        events,
        actions,
        options: riskOptions(CONFIG.riskMonitor),
      });
      const at = new Date("2026-03-02T00:00:00Z");
      const snap = (stale: boolean) => ({
        at,
        exposures: [],
        margins: [],
        feeds: [
          {
            pair: PAIR,
            feeds: [{ source: "chainlink", usable: !stale, ageMs: 0, rate: 1n }],
            disagree: false,
          },
        ],
        mids: new Map(),
        pool: null,
        dailyPnl: 0n,
        failedTopUps: [],
      });
      await monitor.tick(snap(true));
      const opened = (await events.openEvents()).filter((e) => !before.has(e.id));
      expect(opened.map((e) => `${e.severity} ${e.rule} ${e.subject}`)).toEqual([
        "hard feeds USDC/EURC",
        "soft feeds USDC/EURC",
      ]);
      await monitor.tick(snap(false));
      expect((await events.openEvents()).filter((e) => !before.has(e.id))).toEqual([]);

      const ledger = new Ledger(new PrismaLedgerStore(tx));
      const lock = {
        key: "999001:7",
        pair: PAIR,
        side: "sell_base" as const,
        status: "active" as const,
        usdcNotional: 10n,
        eurcAmount: 9n,
        fee: 3n,
        openedAt: at,
        maturity: at,
        closedAt: null,
      };
      await ledger.closeDay("2026-03-02", [lock], { trading: -4n, fees: -1n, funding: 2n });
      await ledger.closeDay("2026-03-02", [lock], { trading: 100n, fees: 0n, funding: 0n });
      expect(await ledger.lockSummary("999001:7")).toEqual({
        fee: 3n,
        hedge_result: -4n,
        funding: 2n,
        venue_fee: -1n,
        yield: 0n,
        net: 0n,
      });
      // A day with no lock open still posts what the venues did, to the book.
      await ledger.closeDay("1999-01-01", [], { trading: -9n, fees: -2n, funding: 1n });
      expect(
        (await new PrismaLedgerStore(tx).entries({ day: "1999-01-01", lockKey: BOOK_KEY })).map(
          (e) => [e.type, e.amount],
        ),
      ).toEqual([
        ["funding", 1n],
        ["hedge_result", -9n],
        ["venue_fee", -2n],
        ["yield", 0n],
      ]);

      await new PrismaReconciliationStore(tx).save({
        id: "00000000-0000-4000-8000-000000000001",
        startedAt: at,
        finishedAt: at,
        ok: false,
        checked: { locks: 1, pairs: 1, venues: 1 },
        mismatches: [
          { kind: "exposure", subject: PAIR, field: "netExposure", expected: "1", actual: "2" },
        ],
        riskEventId: null,
      });
      expect(
        await tx.reconciliationRun.count({ where: { id: "00000000-0000-4000-8000-000000000001" } }),
      ).toBe(1);
    });
  });

  it("keeps hedge fills and the ledger append-only", async () => {
    await inTx(async (tx) => {
      const row = await tx.ledgerEntry.create({
        data: { day: new Date("2026-03-02"), lockKey: "999001:8", type: "fee", amount: "1" },
      });
      await expect(
        tx.$executeRawUnsafe(`UPDATE ledger_entry SET amount = 2 WHERE id = '${row.id}'`),
        // The trigger as the owner; the grants stop it first as a certa_app login.
      ).rejects.toThrow(/append-only|permission denied/);
    });
  });

  it("reviews a reconciliation run: run, risk event and audit log in one go", async () => {
    await inTx(async (tx) => {
      const events = new PrismaRiskEventStore(tx);
      const runs = new PrismaReconciliationStore(tx);
      const at = new Date("2026-12-03T09:00:00.000Z");
      const event = await events.open({
        rule: "reconciliation",
        subject: "run",
        severity: "hard",
        value: "1 mismatch",
        threshold: "none",
        action: "pause, page; review required",
        openedAt: at,
        details: {},
      });
      const id = "00000000-0000-4000-8000-00000000c0de";
      await runs.save({
        id,
        startedAt: at,
        finishedAt: at,
        ok: false,
        checked: { locks: 1, pairs: 1, venues: 1 },
        mismatches: [
          { kind: "pool_reserve", subject: "CertaPool", field: "x", expected: "1", actual: "2" },
        ],
        riskEventId: event.id,
      });
      expect((await runs.unreviewed()).map((r) => r.id)).toContain(id);

      const later = new Date(at.getTime() + 60_000);
      const res = await runs.review(id, { actor: "ops@certa", reason: "indexer lag", at: later });
      expect(res).toMatchObject({ status: "reviewed", run: { reviewedBy: "ops@certa" } });
      expect((await runs.unreviewed()).map((r) => r.id)).not.toContain(id);
      expect((await events.openEvents()).map((e) => e.id)).not.toContain(event.id);
      const audit = await tx.auditLog.findMany({ where: { target: `reconciliation_run:${id}` } });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actor: "ops@certa", reason: "indexer lag" });

      expect(await runs.review(id, { actor: "b", reason: "again", at: later })).toMatchObject({
        status: "already_reviewed",
      });
      expect(
        await runs.review("00000000-0000-4000-8000-000000000000", { actor: "b", reason: "x", at }),
      ).toEqual({ status: "not_found" });
    });
  });
  it("buffer widening survives a restart: no second widening, and restore still undoes it", async () => {
    await inTx(async (tx) => {
      const base = { model: CONFIG.pricing.model, feeTiers: CONFIG.fees.tiers };
      const latestK = async () => {
        const row = await tx.pricingParamVersion.findFirst({ orderBy: { version: "desc" } });
        return row
          ? (row.params as { model: { bufferK: string } }).model.bufferK
          : base.model.bufferK;
      };
      // A known starting point: the local database may already hold a widening from a run
      // of the risk worker, which this control would adopt. Rolled back with the test.
      await tx.pricingParamVersion.create({
        data: { params: base as unknown as object, actor: "test", reason: "test baseline" },
      });
      const k0 = await latestK();
      const first = new PrismaBufferControl(tx, base, "2");
      const widened = await first.widen("soft breach");
      expect(widened).not.toBeNull();
      const wide = await latestK();
      expect(toScaled(wide)).toBe(toScaled(k0) * 2n);

      // A restart: a fresh control knows nothing in memory.
      const again = new PrismaBufferControl(tx, base, "2");
      expect(await again.widen("another soft breach")).toBeNull();
      expect(await latestK()).toBe(wide);
      const restored = await again.restore();
      expect(restored).not.toBeNull();
      expect(toScaled(await latestK())).toBe(toScaled(k0));

      // Each change wrote its audit row, found by the version it names (ids are random UUIDs
      // and every row in one transaction has the same created_at, so neither orders them).
      const reasonOf = async (version: number | null) =>
        (
          await tx.auditLog.findFirst({
            where: { action: "pricing.params.set", target: `pricing_param_version:${version}` },
          })
        )?.reason?.split(" ")[0];
      expect(await reasonOf(widened)).toBe("widen");
      expect(await reasonOf(restored)).toBe("restore");
    });
  });
  it("stores one P&L day start per chain and day, and the day's close so far", async () => {
    await inTx(async (tx) => {
      const chainId = 999_003;
      const store = new PrismaPnlDayStore(tx, chainId);
      const start = {
        day: "2026-03-02",
        basis: "first_snapshot" as const,
        recordedAt: new Date("2026-03-02T09:00:00.000Z"),
        startMarks: new Map<string, bigint | null>([
          ["999003:1", -12_345_678_901_234_567_890n],
          ["999003:2", null],
        ]),
        startVenues: { trading: -5n, fees: -1n, funding: 2n },
      };
      const first = await store.start(start);
      expect(first.created).toBe(true);
      expect(first.day).toEqual({ ...start, close: null });

      // A second process: the unique (chain, day) key keeps the first start.
      const second = await store.start({
        ...start,
        recordedAt: new Date("2026-03-02T09:00:05.000Z"),
        startVenues: { trading: 0n, fees: 0n, funding: 0n },
      });
      expect(second).toEqual({ day: first.day, created: false });
      expect(await tx.pnlDay.count({ where: { chainId } })).toBe(1);
      // Another chain has its own day.
      expect((await new PrismaPnlDayStore(tx, 999_004).start(start)).created).toBe(true);

      const close = {
        at: new Date("2026-03-02T23:59:00.000Z"),
        marks: new Map([["999003:1", 7n]]),
        venues: { trading: 3n, fees: -2n, funding: 0n },
        feesToday: 300_000_000n,
        feeLocks: ["999003:9"],
      };
      await store.checkpoint("2026-03-02", close);
      expect(await store.latest("2026-03-05")).toEqual({ ...start, close });
      expect(await store.latest("2026-03-01")).toBeNull();
    });
  });
});
