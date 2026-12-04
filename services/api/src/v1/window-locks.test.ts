/**
 * Window locks on /v1 (2026-12-04): quote and lock with a window, sandbox time travel to the
 * window start, mid-window and maturity, drawdowns (unsigned and managed), the indexer's
 * drawdown as the API sees it, and settle and cancel acting on the remainder.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { decodeFunctionData } from "viem";
import { linkLockChange } from "@certa/platform";
import { parseWad } from "@certa/pricing-model";
import { drawdownAmounts } from "./drawdowns.js";
import { LOCK_ABI, WINDOW_LOCK_ABI } from "./locks.js";
import { windowTarget } from "./sandbox-window.js";
import {
  WINDOW_LOCK_MANAGER,
  WINDOW_SETTLEMENT,
  activateLock,
  conforms,
  harness,
  type Harness,
} from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

const WALLET = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";
const DAY = 86_400;
const WAD = 10n ** 18n;

describe("drawdown arithmetic (as WindowLockManager.recordDrawdown)", () => {
  const sell = {
    side: "sell_base" as const,
    rate: 918_123_456_789_012_345n,
    usdcNotional: 1_000_000_000n,
    deliverAmount: 1_000_000_000n,
    receiveAmount: 918_123_456n,
    deposit: 50_000_001n,
  };
  it("rounds the other leg against the customer and the deposit down", () => {
    expect(drawdownAmounts(sell, 333_333_333n)).toEqual({
      usdcAmount: 333_333_333n,
      deliverAmount: 333_333_333n,
      receiveAmount: (333_333_333n * sell.rate) / WAD, // floor: the customer receives it
      depositReleased: (50_000_001n * 333_333_333n) / 1_000_000_000n,
    });
    const buy = { ...sell, side: "buy_base" as const, deliverAmount: 918_123_457n };
    buy.receiveAmount = 1_000_000_000n;
    const d = drawdownAmounts(buy, 333_333_333n)!;
    expect(d.receiveAmount).toBe(333_333_333n);
    expect(d.deliverAmount).toBe((333_333_333n * sell.rate + WAD - 1n) / WAD); // ceil: delivered
  });
  it("takes exactly the remainder on the last drawdown, and refuses zero or too much", () => {
    expect(drawdownAmounts(sell, 1_000_000_000n)).toEqual({
      usdcAmount: 1_000_000_000n,
      deliverAmount: 1_000_000_000n,
      receiveAmount: 918_123_456n,
      depositReleased: 50_000_001n,
    });
    expect(drawdownAmounts(sell, 0n)).toBeNull();
    expect(drawdownAmounts(sell, 1_000_000_001n)).toBeNull();
    expect(drawdownAmounts(sell, 1n)).toBeNull(); // 0.918 EURC minor units: nothing to receive
  });
});

describe("window time travel targets", () => {
  const now = 1_000_000n;
  it("opens the window now, puts now halfway, or matures now; never later", () => {
    // Window opens in 2 days, matures in 7: length 5 days.
    const ws = now + 2n * 86_400n;
    const m = now + 7n * 86_400n;
    expect(windowTarget("window_start", now, ws, m, 0n)).toEqual({
      maturity: now + 5n * 86_400n,
      refusal: null,
    });
    expect(windowTarget("mid_window", now, ws, m, 0n).maturity).toBe(now + 216_000n);
    expect(windowTarget("maturity", now, ws, m, 0n).maturity).toBe(now);
    expect(windowTarget("grace_end", now, ws, m, 100n).maturity).toBe(now - 100n);
    expect(windowTarget("window_start", now, now - 1n, m, 0n).refusal).toMatch(/already open/);
    expect(windowTarget("mid_window", now, now - 5n * 86_400n, now + 1n, 0n).refusal).toMatch(
      /halfway/,
    );
  });
});

describe.skipIf(!url)("/v1 window locks", { timeout: 60_000 }, () => {
  let h: Harness;
  let p: Awaited<ReturnType<Harness["partner"]>>;
  let customerId: string;
  let managed: { id: string; wallet: string };

  beforeAll(async () => {
    h = harness();
    p = await h.partner();
    const mk = async (managedWallet: boolean) =>
      (
        await h.post(
          "/v1/customers",
          { name: "Acme", country: "DE", wallets: [WALLET], managedWallet },
          p.auth,
        )
      ).json();
    const c = await mk(false);
    const m = await mk(true);
    await h.db.customer.updateMany({
      where: { id: { in: [c.id, m.id] } },
      data: { kybStatus: "approved" },
    });
    customerId = c.id;
    managed = { id: m.id, wallet: m.managedWallet };
  });
  afterAll(() => h.close());

  const windowQuote = async (extra: object = {}) => {
    const r = await h.post(
      "/v1/quotes",
      {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "1000000000",
        tenorSeconds: 7 * DAY,
        windowStart: new Date(h.clock.now().getTime() + 2 * DAY * 1000).toISOString(),
        customerId,
        ...extra,
      },
      p.auth,
    );
    expect(r.statusCode, r.body).toBe(201);
    return conforms("createQuote", r);
  };

  /** What the indexer does on LockDrawdown: the remainder, the row, the lock.drawdown event. */
  async function indexDrawdown(apiLockId: string, d: Record<string, string>) {
    const a = await h.db.apiLock.findUniqueOrThrow({ where: { id: apiLockId } });
    const m = await h.db.lock.findUniqueOrThrow({ where: { id: a.lockId! } });
    const less = (x: { toFixed(): string }, y: string) =>
      (BigInt(x.toFixed()) - BigInt(y)).toString();
    await h.db.lock.update({
      where: { id: m.id },
      data: {
        usdcNotional: less(m.usdcNotional, d.usdcAmount!),
        deliverAmount: less(m.deliverAmount, d.deliverAmount!),
        receiveAmount: less(m.receiveAmount, d.receiveAmount!),
        deposit: less(m.deposit, d.depositReleased!),
        drawnUsdc: (BigInt(m.drawnUsdc.toFixed()) + BigInt(d.usdcAmount!)).toString(),
        drawdowns: m.drawdowns + 1,
      },
    });
    const row = await h.db.lockDrawdown.create({
      data: {
        chainId: m.chainId,
        lockId: m.id,
        onchainId: m.onchainId,
        seq: m.drawdowns + 1,
        usdcAmount: d.usdcAmount!,
        deliverAmount: d.deliverAmount!,
        receiveAmount: d.receiveAmount!,
        depositReleased: d.depositReleased!,
        reserveAfter: "0",
        txHash: `0x${"d1".repeat(32)}`,
        logIndex: Math.floor(Math.random() * 1e9),
        at: h.clock.now(),
      },
    });
    await linkLockChange(
      h.db,
      { kind: "drawdown", mirrorId: m.id, drawdownId: row.id },
      h.clock.now(),
    );
  }

  it("early, mid-window and at expiry: drawdowns at the locked rate, the rest at maturity", async () => {
    const q = await windowQuote();
    // Maturity counts the tenor from the quote's expiry (30 s), so the window is 5 days and 30 s.
    const length = (Date.parse(q.maturity) - Date.parse(q.windowStart)) / 1000;
    expect(length).toBe(5 * DAY + 30);

    // The lock is created on WindowLockManager, with the signed window.
    const created = conforms("createLock", await h.post("/v1/locks", { quoteId: q.id }, p.auth));
    const [approve, create] = created.transactions;
    expect(decodeFunctionData({ abi: LOCK_ABI, data: approve.data }).args[0]).toBe(
      WINDOW_LOCK_MANAGER,
    );
    expect(create.to).toBe(WINDOW_LOCK_MANAGER);
    const c = decodeFunctionData({ abi: WINDOW_LOCK_ABI, data: create.data });
    expect(c.functionName).toBe("createLock");
    const terms = (c.args as unknown as [{ windowStart: bigint; maturity: bigint }])[0];
    expect(Number(terms.windowStart) * 1000).toBe(Date.parse(q.windowStart));
    expect(created.window).toMatchObject({ drawdowns: 0, drawnUsdc: "0" });

    const { onchainId } = await activateLock(h, created.id);
    const lock = conforms("getLock", await h.get(`/v1/locks/${created.id}`, p.auth));
    expect(lock.window.remaining.usdcNotional).toBe("1000000000");

    // Before the window: refused in plain words.
    const early = await h.post(`/v1/locks/${created.id}/drawdowns`, { usdcAmount: "1" }, p.auth);
    expect(early.statusCode).toBe(409);
    expect(conforms("createDrawdown", early).message).toMatch(/window opens at/);

    // 1. Time travel to the window start, draw 25%.
    const opened = conforms(
      "advanceLock",
      await h.post(`/v1/sandbox/locks/${created.id}/advance`, { to: "window_start" }, p.auth),
    );
    const now = Math.floor(h.clock.now().getTime() / 1000);
    expect(h.sandbox.advanced.at(-1)).toEqual({ onchainId, maturity: BigInt(now + length) });
    expect(Date.parse(opened.window.windowStart) / 1000).toBe(now);
    expect(Date.parse(opened.maturity) / 1000).toBe(now + length);

    const rate = parseWad(q.rate);
    const first = conforms(
      "createDrawdown",
      await h.post(`/v1/locks/${created.id}/drawdowns`, { usdcAmount: "250000000" }, p.auth),
    );
    expect(first).toMatchObject({
      usdcAmount: "250000000",
      deliverAmount: "250000000",
      receiveAmount: ((250_000_000n * rate) / WAD).toString(),
      depositReleased: (BigInt(q.deposit) / 4n).toString(),
      submitted: [],
    });
    expect(first.remaining.usdcNotional).toBe("750000000");
    const [ap, dd] = first.transactions;
    expect(ap.to).toBe(h.chain.usdc);
    expect(decodeFunctionData({ abi: LOCK_ABI, data: ap.data }).args).toEqual([
      WINDOW_SETTLEMENT,
      250_000_000n,
    ]);
    expect(dd.to).toBe(WINDOW_SETTLEMENT);
    expect(decodeFunctionData({ abi: WINDOW_LOCK_ABI, data: dd.data }).args).toEqual([
      onchainId,
      250_000_000n,
    ]);
    await indexDrawdown(created.id, first);
    const after1 = conforms("getLock", await h.get(`/v1/locks/${created.id}`, p.auth));
    expect(after1.window).toMatchObject({
      drawdowns: 1,
      drawnUsdc: "250000000",
      remaining: first.remaining,
    });
    // The quoted amounts stay as quoted.
    expect(after1.usdcNotional).toBe("1000000000");
    const ev = await h.db.event.findFirstOrThrow({
      where: { organisationId: p.orgId, type: "lock.drawdown" },
    });
    expect(ev.data).toMatchObject({
      id: created.id,
      drawdown: { seq: 1, usdcAmount: "250000000" },
    });

    // 2. Mid-window: draw another 40%.
    await h.post(`/v1/sandbox/locks/${created.id}/advance`, { to: "mid_window" }, p.auth);
    const mid = Math.floor(h.clock.now().getTime() / 1000);
    expect(h.sandbox.advanced.at(-1)!.maturity).toBe(BigInt(mid + Math.ceil(length / 2)));
    const tooMuch = await h.post(
      `/v1/locks/${created.id}/drawdowns`,
      { usdcAmount: "750000001" },
      p.auth,
    );
    expect(tooMuch.statusCode).toBe(422);
    expect(conforms("createDrawdown", tooMuch).detail).toEqual({ remaining: "750000000" });
    const second = conforms(
      "createDrawdown",
      await h.post(`/v1/locks/${created.id}/drawdowns`, { usdcAmount: "400000000" }, p.auth),
    );
    expect(second.remaining.usdcNotional).toBe("350000000");
    await indexDrawdown(created.id, second);
    const listed = conforms(
      "listDrawdowns",
      await h.get(`/v1/locks/${created.id}/drawdowns`, p.auth),
    );
    expect(listed.data.map((x: { seq: number }) => x.seq).sort()).toEqual([1, 2]);

    // The cancel price and the settlement preview are those of the remainder.
    const cancel = conforms(
      "cancelLock",
      await h.post(`/v1/locks/${created.id}/cancel`, { previewOnly: true }, p.auth),
    );
    expect(BigInt(cancel.refund) + BigInt(cancel.cost) - BigInt(cancel.extraDue)).toBe(
      BigInt(second.remaining.deposit),
    );
    const preview = conforms(
      "previewSettlement",
      await h.get(`/v1/locks/${created.id}/preview?marketRate=0.9`, p.auth),
    );
    expect(preview.deliverAmount).toBe("350000000");

    // 3. Expiry: the window closes at maturity; what is left settles through WindowSettlement.
    await h.post(`/v1/sandbox/locks/${created.id}/advance`, { to: "maturity" }, p.auth);
    h.clock.advance(1_000);
    const late = await h.post(`/v1/locks/${created.id}/drawdowns`, { usdcAmount: "1000" }, p.auth);
    expect(late.statusCode).toBe(409);
    const settle = conforms(
      "settleLock",
      await h.post(`/v1/locks/${created.id}/settle`, {}, p.auth),
    );
    const [sa, ss] = settle.transactions;
    expect(decodeFunctionData({ abi: LOCK_ABI, data: sa.data }).args).toEqual([
      WINDOW_SETTLEMENT,
      350_000_000n,
    ]);
    expect(ss.to).toBe(WINDOW_SETTLEMENT);
  });

  it("cancels the remainder on WindowLockManager, signed under its domain", async () => {
    const q = await windowQuote({ windowStart: h.clock.now().toISOString() });
    const l = conforms("createLock", await h.post("/v1/locks", { quoteId: q.id }, p.auth));
    const { onchainId } = await activateLock(h, l.id);
    const res = conforms("cancelLock", await h.post(`/v1/locks/${l.id}/cancel`, {}, p.auth));
    const call = res.transactions.at(-1);
    expect(call.to).toBe(WINDOW_LOCK_MANAGER);
    const decoded = decodeFunctionData({ abi: LOCK_ABI, data: call.data });
    expect(decoded.functionName).toBe("cancelLock");
    expect(decoded.args[0]).toBe(onchainId);
  });

  it("sends a managed drawdown from the customer's WeaveOS-held wallet", async () => {
    const q = await windowQuote({
      customerId: managed.id,
      wallet: managed.wallet,
      windowStart: h.clock.now().toISOString(),
    });
    const created = await h.post("/v1/locks", { quoteId: q.id, execution: "managed" }, p.auth);
    expect(created.statusCode, created.body).toBe(201);
    const l = conforms("createLock", created);
    await activateLock(h, l.id);
    const before = h.sends.length;
    const res = conforms(
      "createDrawdown",
      await h.post(
        `/v1/locks/${l.id}/drawdowns`,
        { usdcAmount: "1000000000", execution: "managed" },
        p.auth,
      ),
    );
    expect(res.transactions).toEqual([]);
    expect(res.submitted).toHaveLength(2);
    expect(h.sends.length).toBe(before + 1);
    // The whole remainder: everything moves, the full deposit comes back.
    expect(res).toMatchObject({
      deliverAmount: q.deliverAmount,
      receiveAmount: q.receiveAmount,
      depositReleased: q.deposit,
      remaining: { usdcNotional: "0", deliverAmount: "0", receiveAmount: "0", deposit: "0" },
    });
  });

  it("confirms a managed window lock from its receipt; drawdowns and time travel wait for the mirror", async () => {
    const q = await windowQuote({
      customerId: managed.id,
      wallet: managed.wallet,
      windowStart: h.clock.now().toISOString(),
    });
    const confirmedAt = new Date(h.clock.now().getTime() + 1_000);
    h.chain.confirmAt = confirmedAt;
    let created;
    try {
      created = await h.post("/v1/locks", { quoteId: q.id, execution: "managed" }, p.auth);
    } finally {
      h.chain.confirmAt = null;
    }
    expect(created.statusCode, created.body).toBe(201);
    const l = conforms("createLock", created);
    expect(l).toMatchObject({
      status: "active",
      confirmedAt: confirmedAt.toISOString(),
      chain: { lockId: null },
    });
    // Not indexed yet (the harness does not wait): the routes that need the on-chain id say so.
    const draw = await h.post(
      `/v1/locks/${l.id}/drawdowns`,
      { usdcAmount: "1000000", execution: "managed" },
      p.auth,
    );
    expect(draw.statusCode).toBe(409);
    expect(conforms("createDrawdown", draw).message).toMatch(/being indexed/);
    const travel = await h.post(`/v1/sandbox/locks/${l.id}/advance`, { to: "mid_window" }, p.auth);
    expect(travel.statusCode).toBe(409);
    expect(conforms("advanceLock", travel).message).toMatch(/being indexed/);
    // Once indexed, the drawdown goes through from the remainder.
    await activateLock(h, l.id);
    const res = conforms(
      "createDrawdown",
      await h.post(
        `/v1/locks/${l.id}/drawdowns`,
        { usdcAmount: "250000000", execution: "managed" },
        p.auth,
      ),
    );
    expect(res.remaining.usdcNotional).toBe("750000000");
    expect(conforms("getLock", await h.get(`/v1/locks/${l.id}`, p.auth))).toMatchObject({
      status: "active",
      confirmedAt: confirmedAt.toISOString(),
    });
  });

  it("sizes a drawdown from the chain when the mirror trails one the indexer has not seen", async () => {
    const q = await windowQuote({ windowStart: h.clock.now().toISOString() });
    const created = await h.post("/v1/locks", { quoteId: q.id }, p.auth);
    expect(created.statusCode, created.body).toBe(201);
    const l = conforms("createLock", created);
    await activateLock(h, l.id);
    // On the chain, 600 of the 1,000 USDC were drawn a moment ago; the mirror still has 1,000.
    const rate = parseWad(q.rate);
    const left = {
      usdcNotional: 400_000_000n,
      deliverAmount: 400_000_000n,
      receiveAmount: BigInt(q.receiveAmount) - (600_000_000n * rate) / 10n ** 18n,
      deposit: BigInt(q.deposit) - (BigInt(q.deposit) * 3n) / 5n,
      rate,
    };
    h.chain.windowRemainder = async () => left;
    try {
      const res = conforms(
        "createDrawdown",
        await h.post(`/v1/locks/${l.id}/drawdowns`, { usdcAmount: "100000000" }, p.auth),
      );
      expect(res.depositReleased).toBe(((left.deposit * 100_000_000n) / 400_000_000n).toString());
      expect(res.remaining.usdcNotional).toBe("300000000");
      const tooMuch = await h.post(
        `/v1/locks/${l.id}/drawdowns`,
        { usdcAmount: "400000001" },
        p.auth,
      );
      expect(tooMuch.statusCode).toBe(422);
      h.chain.windowRemainder = async () => ({ ...left, usdcNotional: 0n });
      const none = await h.post(`/v1/locks/${l.id}/drawdowns`, { usdcAmount: "1" }, p.auth);
      expect(none.statusCode).toBe(409);
    } finally {
      delete h.chain.windowRemainder;
    }
  });

  it("refuses drawdowns and window travel on a regular lock, and windows after maturity", async () => {
    const r = await h.post(
      "/v1/quotes",
      {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "1000000000",
        tenorSeconds: 7 * DAY,
        customerId,
      },
      p.auth,
    );
    const q = r.json();
    expect(q.windowStart).toBeNull();
    const l = (await h.post("/v1/locks", { quoteId: q.id }, p.auth)).json();
    await activateLock(h, l.id);
    expect(conforms("getLock", await h.get(`/v1/locks/${l.id}`, p.auth)).window).toBeNull();
    const d = await h.post(`/v1/locks/${l.id}/drawdowns`, { usdcAmount: "1000" }, p.auth);
    expect(d.statusCode).toBe(409);
    expect(conforms("createDrawdown", d).message).toMatch(/Only a window lock/);
    const t = await h.post(`/v1/sandbox/locks/${l.id}/advance`, { to: "mid_window" }, p.auth);
    expect(t.statusCode).toBe(409);
    expect(
      conforms("listDrawdowns", await h.get(`/v1/locks/${l.id}/drawdowns`, p.auth)).data,
    ).toEqual([]);

    const bad = await h.post(
      "/v1/quotes",
      {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "1000000000",
        tenorSeconds: 7 * DAY,
        windowStart: new Date(h.clock.now().getTime() + 8 * DAY * 1000).toISOString(),
        customerId,
      },
      p.auth,
    );
    expect(bad.statusCode).toBe(400);
    expect(conforms("createQuote", bad).field).toBe("windowStart");
  });
});
