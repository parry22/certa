/**
 * The sandbox's simulated hedging market (decision 2026-12-04, "Hedge demo: simulated market"):
 * who may move it, what a stale freeze does to quotes, and the per-lock hedge report.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { SIM_MARKET_LABEL } from "@certa/adapters";
import { ApiError } from "./errors.js";
import { decimal, operatorOf } from "./sandbox-market.js";
import {
  ADMIN_TOKEN,
  OPS_TOKEN,
  activateLock,
  conforms,
  harness,
  type Harness,
} from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;
const WALLET = privateKeyToAddress(generatePrivateKey());
const WAD = 10n ** 18n;
const ops = { authorization: `Bearer ${OPS_TOKEN}` };

describe("operatorOf", () => {
  const refused = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      return e instanceof ApiError ? `${e.status} ${e.code}` : String(e);
    }
    return "allowed";
  };

  it("needs a token configured, then one of them", () => {
    expect(refused(() => operatorOf("Bearer x", {}))).toBe("503 UNAVAILABLE");
    const tokens = { admin: ADMIN_TOKEN, ops: OPS_TOKEN };
    expect(refused(() => operatorOf(undefined, tokens))).toBe("401 UNAUTHORIZED");
    expect(refused(() => operatorOf("Bearer sk_test_abc", tokens))).toBe("401 UNAUTHORIZED");
    expect(operatorOf(`Bearer ${ADMIN_TOKEN}`, tokens)).toBe("admin");
    expect(operatorOf([`Bearer ${OPS_TOKEN}`], tokens)).toBe("sandbox-ops");
    // Only the ops token set: the admin token is no operator token.
    expect(refused(() => operatorOf(`Bearer ${ADMIN_TOKEN}`, { ops: OPS_TOKEN }))).toBe(
      "401 UNAUTHORIZED",
    );
  });

  it("shows 18-decimal numbers as decimals", () => {
    expect(decimal(WAD + WAD / 4n)).toBe("1.25");
    expect(decimal(2n * WAD)).toBe("2");
    expect(decimal(925_925_925_925_925_926n)).toBe("0.92592593");
  });
});

describe.skipIf(!url)("/v1/sandbox/market and hedge report", { timeout: 60_000 }, () => {
  let h: Harness;
  beforeAll(() => {
    h = harness({ simQuotes: true });
  });
  afterAll(() => h.close());

  async function approvedCustomer(auth: Record<string, string>) {
    const c = await h.post(
      "/v1/customers",
      { name: "Hedge demo", country: "DE", wallets: [WALLET], managedWallet: true },
      auth,
    );
    expect(c.statusCode, c.body).toBe(201);
    await h.db.customer.update({ where: { id: c.json().id }, data: { kybStatus: "approved" } });
    return c.json() as { id: string };
  }

  const quoteBody = (customerId: string) => ({
    pair: "USDC/EURC",
    side: "sell_base",
    usdcNotional: "10000000",
    tenorSeconds: 86_400,
    customerId,
  });

  it("reads the market publicly, with the label and the venue", async () => {
    const res = await h.get("/v1/sandbox/market");
    expect(res.statusCode, res.body).toBe(200);
    const body = conforms("getSandboxMarket", res);
    expect(body.label).toBe(SIM_MARKET_LABEL);
    expect(body.liveEurUsd).toBe("1.08");
    expect(body.source).toBe("fixed");
    expect(body.venue).toEqual({ name: "sim-venue", feeBps: 2, fundingBps: -158.5 });
  });

  it("lets only operator tokens move it, and says who did", async () => {
    const body = { kind: "shock", eurMoveBps: 500, ttlSeconds: 60, actor: "ops drill" };
    expect((await h.post("/v1/sandbox/market", body)).statusCode).toBe(401);
    const { auth } = await h.partner();
    const key = await h.post("/v1/sandbox/market", body, auth);
    expect(key.statusCode).toBe(401);
    conforms("setSandboxMarket", key);
    const bad = await h.post("/v1/sandbox/market", body, { authorization: "Bearer nope" });
    expect(bad.statusCode).toBe(401);

    const res = await h.post("/v1/sandbox/market", body, ops);
    expect(res.statusCode, res.body).toBe(200);
    const m = conforms("setSandboxMarket", res);
    expect(m.shiftBps).toBe(500);
    expect(m.eurUsd).toBe("1.134");
    expect(m.overlay).toMatchObject({ kind: "shock", setBy: "ops drill (sandbox-ops token)" });
    expect(Date.parse(m.overlay.expiresAt) - Date.parse(m.overlay.setAt)).toBe(60_000);
    expect(m.history[0]).toMatchObject({ by: "ops drill (sandbox-ops token)", action: "set" });

    const cleared = await h.post(
      "/v1/sandbox/market",
      { kind: "clear", actor: "ops drill" },
      { authorization: `Bearer ${ADMIN_TOKEN}` },
    );
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toMatchObject({ shiftBps: 0, overlay: null });
    expect(cleared.json().history[0]).toMatchObject({ by: "ops drill (admin token)" });
  });

  it("refuses emails as the actor and ramps longer than the change lasts", async () => {
    const email = await h.post(
      "/v1/sandbox/market",
      { kind: "shock", eurMoveBps: 100, actor: "dev@example.com" },
      ops,
    );
    expect(email.statusCode).toBe(400);
    conforms("setSandboxMarket", email);
    const ramp = await h.post(
      "/v1/sandbox/market",
      { kind: "move", eurMoveBps: 100, rampSeconds: 120, ttlSeconds: 60, actor: "ops" },
      ops,
    );
    expect(ramp.statusCode, ramp.body).toBe(400);
    const big = await h.post(
      "/v1/sandbox/market",
      { kind: "shock", eurMoveBps: 5000, actor: "ops" },
      ops,
    );
    expect(big.statusCode).toBe(400);
  });

  it("pauses quotes with STALE_PRICE while frozen as stale, and quotes again once cleared", async () => {
    const { auth, orgId } = await h.partner();
    h.partners.add(orgId);
    const c = await approvedCustomer(auth);
    const frozen = await h.post("/v1/sandbox/market", { kind: "stale", actor: "drill" }, ops);
    expect(frozen.statusCode, frozen.body).toBe(200);
    expect(frozen.json().stale).toBe(true);
    try {
      const q = await h.post("/v1/quotes", quoteBody(c.id), auth);
      expect(q.statusCode, q.body).toBe(503);
      expect(conforms("createQuote", q).code).toBe("STALE_PRICE");
    } finally {
      await h.post("/v1/sandbox/market", { kind: "clear", actor: "drill" }, ops);
    }
    const q = await h.post("/v1/quotes", quoteBody(c.id), auth);
    expect(q.statusCode, q.body).toBe(201);
  });

  it("reports a settled lock's net against the margin its quote priced in", async () => {
    // Far ahead of any hedge order other test files (or a running hedger) wrote: the report finds
    // a lock's orders by time.
    h.clock.advance((200 * 365 + Math.floor(Math.random() * 3650)) * 86_400_000);
    const { auth, orgId } = await h.partner();
    h.partners.add(orgId);
    const c = await approvedCustomer(auth);
    const q = await h.post("/v1/quotes", quoteBody(c.id), auth);
    expect(q.statusCode, q.body).toBe(201);
    const reference = `hedge-demo:test:${randomUUID()}`;
    const lockRes = await h.post("/v1/locks", { quoteId: q.json().id, reference }, auth);
    expect(lockRes.statusCode, lockRes.body).toBe(201);
    const apiLockId = lockRes.json().id as string;
    await activateLock(h, apiLockId);

    // The hedge opens at the mid (EUR/USD 1.08), paying the venue's 2 bps. The hedger sizes
    // it on the lock's EURC leg (decision 2026-12-04): N = E / mid of USDC.
    const quoteRow = await h.db.quote.findUniqueOrThrow({ where: { id: q.json().id } });
    const E = BigInt(quoteRow.receiveAmount.toFixed());
    const mid0 = (WAD * WAD * 100n) / 108n / WAD;
    const N = (E * WAD) / mid0;
    const fee = (N * 2n) / 10_000n;
    h.clock.advance(2_000);
    await h.db.hedgeOrder.create({
      data: {
        venue: "sim-venue",
        pair: "USDC/EURC",
        side: "sell",
        size: N.toString(),
        filled: N.toString(),
        avgRate: mid0.toString(),
        fee: fee.toString(),
        status: "filled",
        reason: { mid: mid0.toString() },
        createdAt: h.clock.now(),
      },
    });

    const open = await h.get(`/v1/sandbox/hedge/report?lock=${apiLockId}`);
    expect(open.statusCode, open.body).toBe(200);
    const o = conforms("getSandboxHedgeReport", open).locks[0];
    expect(o).toMatchObject({ basis: "mark", pass: null, reference });

    // EUR 10% dearer by settlement: the lock loses, the hedge gains about as much.
    h.clock.advance(86_400_000);
    const mid1 = (mid0 * 10_000n) / 11_000n;
    const a = await h.db.apiLock.findUniqueOrThrow({ where: { id: apiLockId } });
    await h.db.apiLock.update({ where: { id: apiLockId }, data: { status: "settled" } });
    await h.db.lock.update({
      where: { id: a.lockId! },
      data: { status: "settled", closedAt: h.clock.now() },
    });
    h.clock.advance(3_000);
    await h.db.hedgeOrder.create({
      data: {
        venue: "sim-venue",
        pair: "USDC/EURC",
        side: "buy",
        size: N.toString(),
        filled: N.toString(),
        avgRate: mid1.toString(),
        fee: fee.toString(),
        status: "filled",
        reason: { mid: mid1.toString() },
        createdAt: h.clock.now(),
      },
    });

    const res = await h.get(`/v1/sandbox/hedge/report?lock=${apiLockId}`);
    expect(res.statusCode, res.body).toBe(200);
    const body = conforms("getSandboxHedgeReport", res);
    expect(body.label).toBe(SIM_MARKET_LABEL);
    expect(body.toleranceBps).toBe(5);
    const r = body.locks[0];
    expect(r).toMatchObject({
      basis: "settled",
      status: "settled",
      venueFees: String(-2n * fee),
    });
    expect(BigInt(r.lockPnl)).toBeLessThan(-800_000n);
    expect(BigInt(r.hedgePnl)).toBeGreaterThan(800_000n);
    expect(Math.abs(r.deviationBps)).toBeLessThan(5);
    expect(r.pass).toBe(true);
    expect(r.quote).toMatchObject({ spot: expect.stringMatching(/^0\.92/) });
    expect(BigInt(r.eurcAmount)).toBeGreaterThan(9_000_000n);
    expect(body.summary).toEqual({ count: 1, passed: 1, failed: 0, open: 0 });

    // The public list holds demo locks only, newest first.
    const list = conforms(
      "getSandboxHedgeReport",
      await h.get("/v1/sandbox/hedge/report?limit=50"),
    );
    expect(list.locks.every((l: { reference: string }) => l.reference.startsWith("hedge-demo:")));
    expect(list.locks.some((l: { lockId: string }) => l.lockId === apiLockId)).toBe(true);

    const hedge = await h.get("/v1/sandbox/hedge?limit=5");
    expect(hedge.statusCode, hedge.body).toBe(200);
    conforms("getSandboxHedge", hedge);

    expect((await h.get(`/v1/sandbox/hedge/report?lock=${randomUUID()}`)).statusCode).toBe(404);
  });
});

describe.skipIf(!url)("/v1/sandbox/market outside the sandbox", { timeout: 60_000 }, () => {
  let h: Harness;
  beforeAll(() => {
    h = harness({ env: "production" });
  });
  afterAll(() => h.close());

  it("is not there", async () => {
    const res = await h.get("/v1/sandbox/market");
    expect(res.statusCode).toBe(422);
    expect(conforms("getSandboxMarket", res).code).toBe("NOT_AVAILABLE_IN_MODE");
    const set = await h.post("/v1/sandbox/market", { kind: "clear", actor: "ops" }, ops);
    expect(set.statusCode).toBe(422);
    expect((await h.get("/v1/sandbox/hedge/report")).statusCode).toBe(422);
  });
});
