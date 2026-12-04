import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "dotenv";
import { createDb, type PrismaClient } from "@certa/db";
import { linkLockChange } from "./index.js";

config({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;
const T0 = new Date("2026-12-03T10:00:00.000Z");
const WALLET = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";

describe.skipIf(!url)("linking chain locks to /v1 locks", { timeout: 30_000 }, () => {
  let db: PrismaClient;
  let orgId: string;
  let customerId: string;
  beforeAll(async () => {
    db = createDb(url!);
    const org = await db.organisation.create({
      data: { name: "Link test", mode: "test", partnerId: `0x${randomBytes(32).toString("hex")}` },
    });
    orgId = org.id;
    const c = await db.customer.create({
      data: { organisationId: orgId, mode: "test", name: "Acme", country: "DE", wallets: [WALLET] },
    });
    customerId = c.id;
  });
  afterAll(() => db.$disconnect());

  const nonce = () => BigInt(`0x${randomBytes(31).toString("hex")}`);

  async function quote(n: bigint, v1 = true) {
    return db.quote.create({
      data: {
        id: randomUUID(),
        apiKeyHash: "x",
        pair: "USDC/EURC",
        side: "sell_base",
        customer: WALLET,
        receiver: WALLET,
        usdcNotional: "1000000000",
        deliverAmount: "1000000000",
        receiveAmount: "918000000",
        rate: "918000000000000000",
        fee: "3000000",
        partnerMarkup: "0",
        deposit: "50000000",
        maturity: new Date(T0.getTime() + 7 * 86_400_000),
        expiry: new Date(T0.getTime() + 30_000),
        nonce: n.toString(),
        partnerId: `0x${"0".repeat(64)}`,
        components: {},
        paramsVersion: 0,
        digest: "0x",
        signature: "0x",
        ...(v1 ? { organisationId: orgId, customerId, mode: "test" } : {}),
      },
    });
  }

  async function mirror() {
    return db.lock.create({
      data: {
        chainId: 31337,
        onchainId: String(Math.floor(Math.random() * 1e12)),
        customer: WALLET,
        receiver: WALLET,
        pair: "USDC/EURC",
        side: "sell_base",
        status: "active",
        usdcNotional: "1000000000",
        deliverAmount: "1000000000",
        receiveAmount: "918000000",
        rate: "918000000000000000",
        deposit: "50000000",
        reserve: "1",
        fee: "3000000",
        partnerMarkup: "0",
        partnerId: `0x${"0".repeat(64)}`,
        openedAt: T0,
        maturity: new Date(T0.getTime() + 7 * 86_400_000),
        createTx: `0x${"cd".repeat(32)}`,
      },
    });
  }

  const eventsFor = async (apiLockId: string) =>
    (await db.event.findMany({ where: { organisationId: orgId }, orderBy: { createdAt: "asc" } }))
      .filter((e) => (e.data as { id: string }).id === apiLockId)
      .map((e) => [e.type, (e.data as { status: string }).status]);

  it("activates the accepted lock, then closes it, one event each", async () => {
    const n = nonce();
    const q = await quote(n);
    const a = await db.apiLock.create({
      data: {
        organisationId: orgId,
        mode: "test",
        quoteId: q.id,
        customerId,
        usdcNotional: q.usdcNotional,
        maturity: q.maturity,
        execution: "unsigned",
        status: "pending",
      },
    });
    const m = await mirror();
    expect(await linkLockChange(db, { kind: "created", mirrorId: m.id, quoteNonce: n }, T0)).toBe(
      a.id,
    );
    const active = await db.apiLock.findUniqueOrThrow({ where: { id: a.id } });
    expect(active).toMatchObject({ status: "active", lockId: m.id });

    await linkLockChange(db, { kind: "closed", mirrorId: m.id, status: "cancelled" }, T0);
    // The second close event of the same cancel is ignored.
    expect(
      await linkLockChange(db, { kind: "closed", mirrorId: m.id, status: "cancelled" }, T0),
    ).toBeNull();
    expect(await eventsFor(a.id)).toEqual([
      ["lock.created", "active"],
      ["lock.cancelled", "cancelled"],
    ]);
    const ev = await db.event.findFirstOrThrow({
      where: { organisationId: orgId, type: "lock.created" },
    });
    expect(ev.data).toMatchObject({ chain: { lockId: m.onchainId.toFixed(), chainId: 31337 } });
  });

  it("creates the /v1 lock when the customer submits the quote straight to the chain", async () => {
    const n = nonce();
    const q = await quote(n);
    const m = await mirror();
    const id = await linkLockChange(db, { kind: "created", mirrorId: m.id, quoteNonce: n }, T0);
    expect(id).not.toBeNull();
    expect(await db.apiLock.findUniqueOrThrow({ where: { quoteId: q.id } })).toMatchObject({
      id,
      status: "active",
      execution: "unsigned",
    });
    expect(await eventsFor(id!)).toEqual([["lock.created", "active"]]);
  });

  it("follows a sandbox time travel: the /v1 lock and its Lock object take the new maturity", async () => {
    const n = nonce();
    await quote(n);
    const m = await mirror();
    const id = await linkLockChange(db, { kind: "created", mirrorId: m.id, quoteNonce: n }, T0);
    const advanced = new Date(T0.getTime() + 60_000);
    await db.lock.update({ where: { id: m.id }, data: { maturity: advanced } });
    expect(await linkLockChange(db, { kind: "maturity", mirrorId: m.id }, T0)).toBe(id);
    expect((await db.apiLock.findUniqueOrThrow({ where: { id: id! } })).maturity).toEqual(advanced);

    await db.lock.update({ where: { id: m.id }, data: { status: "settled", closedAt: T0 } });
    await linkLockChange(db, { kind: "closed", mirrorId: m.id, status: "settled" }, T0);
    const settled = await db.event.findFirstOrThrow({
      where: { organisationId: orgId, type: "lock.settled" },
      orderBy: { createdAt: "desc" },
    });
    expect(settled.data).toMatchObject({ id, maturity: advanced.toISOString() });
  });

  it("window locks: lock.drawdown carries the drawdown and the remainder", async () => {
    const n = nonce();
    const q = await quote(n);
    const windowStart = new Date(T0.getTime() + 86_400_000);
    // quote is append-only: the window would be written with the row; here the mirror has it.
    const m = await db.lock.update({
      where: { id: (await mirror()).id },
      data: { kind: "window", windowStart },
    });
    const id = await linkLockChange(db, { kind: "created", mirrorId: m.id, quoteNonce: n }, T0);
    const created = await db.event.findFirstOrThrow({
      where: { organisationId: orgId, type: "lock.created" },
      orderBy: { createdAt: "desc" },
    });
    expect((created.data as { window: unknown }).window).toEqual({
      windowStart: windowStart.toISOString(),
      drawdowns: 0,
      drawnUsdc: "0",
      remaining: {
        usdcNotional: "1000000000",
        deliverAmount: "1000000000",
        receiveAmount: "918000000",
        deposit: "50000000",
      },
    });

    // What the indexer does on LockDrawdown: shrink the row, add the drawdown.
    await db.lock.update({
      where: { id: m.id },
      data: {
        usdcNotional: "600000000",
        deliverAmount: "600000000",
        receiveAmount: "550800000",
        deposit: "30000000",
        drawnUsdc: "400000000",
        drawdowns: 1,
      },
    });
    const d = await db.lockDrawdown.create({
      data: {
        chainId: 31337,
        lockId: m.id,
        onchainId: m.onchainId,
        seq: 1,
        usdcAmount: "400000000",
        deliverAmount: "400000000",
        receiveAmount: "367200000",
        depositReleased: "20000000",
        reserveAfter: "0",
        txHash: `0x${"ef".repeat(32)}`,
        logIndex: Math.floor(Math.random() * 1e6),
        at: T0,
      },
    });
    expect(
      await linkLockChange(db, { kind: "drawdown", mirrorId: m.id, drawdownId: d.id }, T0),
    ).toBe(id);
    const ev = await db.event.findFirstOrThrow({
      where: { organisationId: orgId, type: "lock.drawdown" },
      orderBy: { createdAt: "desc" },
    });
    expect(ev.data).toMatchObject({
      id,
      status: "active",
      usdcNotional: q.usdcNotional.toFixed(),
      window: {
        drawdowns: 1,
        drawnUsdc: "400000000",
        remaining: { usdcNotional: "600000000", receiveAmount: "550800000", deposit: "30000000" },
      },
      drawdown: { seq: 1, usdcAmount: "400000000", receiveAmount: "367200000" },
    });
  });

  it("leaves pricing-service locks alone", async () => {
    const n = nonce();
    await quote(n, false);
    const m = await mirror();
    expect(
      await linkLockChange(db, { kind: "created", mirrorId: m.id, quoteNonce: n }, T0),
    ).toBeNull();
    expect(
      await linkLockChange(db, { kind: "closed", mirrorId: m.id, status: "settled" }, T0),
    ).toBeNull();
  });
});
