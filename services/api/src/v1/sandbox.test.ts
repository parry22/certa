/**
 * The developer sandbox (Phase 5): sign-up, faucet, time travel, scenarios, quote expiry, and
 * customer tokens for the Lock button widget.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { memoryAlertGate } from "./sandbox.js";
import { activateLock, conforms, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;
// A wallet of this file's own: limits sum open locks by wallet address, so sharing one with
// another test file that runs at the same time would move that file's numbers.
const WALLET = privateKeyToAddress(generatePrivateKey());

describe.skipIf(!url)("/v1 sandbox", { timeout: 60_000 }, () => {
  let h: Harness;
  beforeAll(() => {
    h = harness();
  });
  afterAll(() => h.close());

  async function approvedCustomer(auth: Record<string, string>, managed = true) {
    const c = await h.post(
      "/v1/customers",
      {
        name: "Acme",
        country: "DE",
        wallets: [WALLET],
        managedWallet: managed,
      },
      auth,
    );
    expect(c.statusCode).toBe(201);
    await h.db.customer.update({ where: { id: c.json().id }, data: { kybStatus: "approved" } });
    return c.json() as { id: string; managedWallet: string | null };
  }

  async function quote(auth: Record<string, string>, customerId: string) {
    const q = await h.post(
      "/v1/quotes",
      {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "10000000",
        tenorSeconds: 7 * 86_400,
        customerId,
      },
      auth,
    );
    expect(q.statusCode, q.body).toBe(201);
    return q.json() as { id: string; maturity: string };
  }

  it("signs up in one call: an organisation and an sk_test_ key with every scope", async () => {
    const res = await h.post("/v1/sandbox/signup", { email: "Dev@Example.com" });
    expect(res.statusCode, res.body).toBe(201);
    const body = conforms("sandboxSignup", res);
    expect(body.apiKey.secret).toMatch(/^sk_test_/);
    expect(body.apiKey.scopes.sort()).toEqual(["admin", "lock", "quote", "read"]);
    const me = await h.get("/v1/customers", { authorization: `Bearer ${body.apiKey.secret}` });
    expect(me.statusCode).toBe(200);

    h.setSignupsLeft(0);
    const limited = await h.post("/v1/sandbox/signup", { email: "again@example.com" });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBe("3600");
    h.setSignupsLeft(1_000);
  });

  it("sends 15 USDC (and 15 EURC when asked) once per organisation per day, and says when it is empty", async () => {
    const { auth } = await h.partner();
    const c = await approvedCustomer(auth);
    const res = await h.post("/v1/sandbox/faucet", { customerId: c.id, eurc: true }, auth);
    expect(res.statusCode, res.body).toBe(201);
    const body = conforms("sandboxFaucet", res);
    expect(body).toMatchObject({ wallet: c.managedWallet, usdc: "15000000", eurc: "15000000" });
    expect(body.submitted).toHaveLength(2);
    expect(h.sandbox.sentFromFaucet.slice(-2)).toEqual([
      { token: "USDC", to: c.managedWallet, amount: 15_000_000n },
      { token: "EURC", to: c.managedWallet, amount: 15_000_000n },
    ]);

    const again = await h.post("/v1/sandbox/faucet", { customerId: c.id }, auth);
    expect(again.statusCode).toBe(429);
    expect(Number(again.headers["retry-after"])).toBeGreaterThan(86_000);

    const other = await h.partner();
    const c2 = await approvedCustomer(other.auth);
    const wrong = await h.post(
      "/v1/sandbox/faucet",
      { customerId: c2.id, wallet: "0x0000000000000000000000000000000000000001" },
      other.auth,
    );
    expect(wrong.statusCode).toBe(400);
    h.sandbox.balances.usdc = 1n;
    const empty = await h.post("/v1/sandbox/faucet", { customerId: c2.id }, other.auth);
    expect(empty.statusCode).toBe(503);
    expect(empty.json().code).toBe("FAUCET_EMPTY");
    h.sandbox.balances.usdc = 1_000_000_000n;
    // A refused request is no grant: the next one still works. Without `eurc` only USDC goes.
    const usdcOnly = await h.post("/v1/sandbox/faucet", { customerId: c2.id }, other.auth);
    expect(usdcOnly.statusCode).toBe(201);
    expect(usdcOnly.json()).toMatchObject({ usdc: "15000000", eurc: "0" });
    expect(usdcOnly.json().submitted).toHaveLength(1);
  });

  it("records a grant before sending, so a retry after a failed write never sends twice", async () => {
    const { auth } = await h.partner();
    const c = await approvedCustomer(auth);
    const send = h.sandbox.faucetSend;
    // The transfer goes, then the database refuses its hash (a NUL byte is not valid text in
    // Postgres): the request fails after the send.
    h.sandbox.faucetSend = async (...a) => `${await send(...a)}\u0000` as Hex;
    const key = randomUUID();
    const before = h.sandbox.sentFromFaucet.length;
    let failed;
    try {
      failed = await h.post(
        "/v1/sandbox/faucet",
        { customerId: c.id },
        { ...auth, "idempotency-key": key },
      );
    } finally {
      h.sandbox.faucetSend = send;
    }
    expect(failed.statusCode).toBe(500);
    expect(h.sandbox.sentFromFaucet.length).toBe(before + 1);
    // The same request again: the grant counts, so the faucet refuses instead of sending.
    const retry = await h.post(
      "/v1/sandbox/faucet",
      { customerId: c.id },
      { ...auth, "idempotency-key": key },
    );
    expect(retry.statusCode, retry.body).toBe(429);
    expect(h.sandbox.sentFromFaucet.length).toBe(before + 1);
  });

  it("does not count a grant whose transfer failed", async () => {
    const { auth } = await h.partner();
    const c = await approvedCustomer(auth);
    const send = h.sandbox.faucetSend;
    h.sandbox.faucetSend = async () => {
      throw new Error("replacement transaction underpriced");
    };
    let failed;
    try {
      failed = await h.post("/v1/sandbox/faucet", { customerId: c.id }, auth);
    } finally {
      h.sandbox.faucetSend = send;
    }
    expect(failed.statusCode).toBe(422);
    expect(conforms("sandboxFaucet", failed).code).toBe("TRANSACTION_FAILED");
    const ok = await h.post("/v1/sandbox/faucet", { customerId: c.id }, auth);
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().submitted).toHaveLength(1);
  });

  it("stops at the daily total across organisations, with Retry-After", async () => {
    const { auth } = await h.partner();
    const c = await approvedCustomer(auth);
    const day = await h.db.sandboxFaucetGrant.findMany({
      where: { createdAt: { gt: new Date(Date.now() - 86_400_000) } },
      select: { usdc: true },
    });
    const sent = day.reduce((s, g) => s + BigInt(g.usdc.toFixed(0)), 0n);
    // The total already sent is the cap: one more grant would pass it.
    h.sandbox.faucetAmounts = { usdc: 15_000_000n, eurc: 15_000_000n, dailyUsdc: sent };
    try {
      const res = await h.post("/v1/sandbox/faucet", { customerId: c.id }, auth);
      expect(res.statusCode, res.body).toBe(503);
      expect(res.json().code).toBe("FAUCET_EMPTY");
      expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    } finally {
      h.sandbox.faucetAmounts = { usdc: 15_000_000n, eurc: 15_000_000n, dailyUsdc: 10n ** 30n };
    }
  });

  it("alerts once per asset per 6 hours when the faucet wallet falls below its floor", async () => {
    // A fresh gate: an earlier test emptied the faucet, which already alerted.
    h.faucetAlerts.gate = memoryAlertGate(() => h.clock.now().getTime());
    const sent = h.faucetAlerts.sent;
    const start = sent.length;
    const grant = async () => {
      const { auth } = await h.partner();
      const c = await approvedCustomer(auth);
      return h.post("/v1/sandbox/faucet", { customerId: c.id, eurc: true }, auth);
    };
    // 30 USDC: one grant of 15 leaves 15, below the 20 USDC floor. EURC stays well above.
    h.sandbox.balances = { usdc: 30_000_000n, eurc: 1_000_000_000n };
    try {
      expect((await grant()).statusCode).toBe(201);
      expect(sent.slice(start)).toEqual([
        {
          subject: "Sandbox faucet low on test USDC",
          text: expect.stringContaining("holds 15 test USDC, below its floor of 20."),
        },
      ]);
      // The next grant empties it, and the one after is refused: no second alert within 6 hours.
      expect((await grant()).statusCode).toBe(201);
      const empty = await grant();
      expect(empty.statusCode).toBe(503);
      expect(conforms("sandboxFaucet", empty)).toMatchObject({
        code: "FAUCET_EMPTY",
        message: expect.stringContaining(
          "holds 0 test USDC, less than one grant of 15. It is topped up by hand",
        ),
      });
      expect(sent.length).toBe(start + 1);

      // EURC has its own floor (10 EURC) and its own 6 hours.
      h.sandbox.balances = { usdc: 1_000_000_000n, eurc: 20_000_000n };
      expect((await grant()).statusCode).toBe(201);
      expect(sent.slice(start + 1)).toEqual([
        {
          subject: "Sandbox faucet low on test EURC",
          text: expect.stringContaining("holds 5 test EURC, below its floor of 10."),
        },
      ]);

      // 6 hours later the wallet is still empty: the alert goes out again.
      h.sandbox.balances = { usdc: 0n, eurc: 1_000_000_000n };
      h.clock.advance(6 * 3_600_000);
      expect((await grant()).statusCode).toBe(503);
      expect(sent.slice(start + 2).map((a) => a.subject)).toEqual([
        "Sandbox faucet low on test USDC",
      ]);
    } finally {
      h.sandbox.balances = { usdc: 1_000_000_000n, eurc: 1_000_000_000n };
    }
  });

  it("time travels a lock to maturity, then it settles at once; or past its grace", async () => {
    const { auth } = await h.partner();
    const c = await approvedCustomer(auth);
    const q = await quote(auth, c.id);
    const lock = (await h.post("/v1/locks", { quoteId: q.id }, auth)).json();
    const { onchainId } = await activateLock(h, lock.id);

    const early = await h.post(`/v1/locks/${lock.id}/settle`, {}, auth);
    expect(early.statusCode).toBe(409);

    const res = await h.post(`/v1/sandbox/locks/${lock.id}/advance`, { to: "maturity" }, auth);
    expect(res.statusCode, res.body).toBe(200);
    const body = conforms("advanceLock", res);
    const now = BigInt(Math.floor(h.clock.now().getTime() / 1000));
    expect(h.sandbox.advanced.at(-1)).toEqual({ onchainId, maturity: now });
    expect(Date.parse(body.maturity)).toBe(Number(now) * 1000);
    expect(body.submitted).toHaveLength(1);
    expect((await h.get(`/v1/locks/${lock.id}`, auth)).json().maturity).toBe(body.maturity);

    expect((await h.post(`/v1/locks/${lock.id}/settle`, {}, auth)).statusCode).toBe(200);
    const twice = await h.post(`/v1/sandbox/locks/${lock.id}/advance`, { to: "maturity" }, auth);
    expect(twice.statusCode).toBe(409);
    const grace = await h.post(`/v1/sandbox/locks/${lock.id}/advance`, { to: "grace_end" }, auth);
    expect(grace.statusCode).toBe(200);
    expect(h.sandbox.advanced.at(-1)!.maturity).toBe(now - 48n * 3600n);
  });

  it("moves the market for one organisation's cancellation prices only", async () => {
    const a = await h.partner();
    const b = await h.partner();
    const ca = await approvedCustomer(a.auth);
    const cb = await approvedCustomer(b.auth);
    const la = (
      await h.post("/v1/locks", { quoteId: (await quote(a.auth, ca.id)).id }, a.auth)
    ).json();
    const lb = (
      await h.post("/v1/locks", { quoteId: (await quote(b.auth, cb.id)).id }, b.auth)
    ).json();
    await activateLock(h, la.id);
    await activateLock(h, lb.id);
    const cost = async (id: string, auth: Record<string, string>) =>
      BigInt((await h.post(`/v1/locks/${id}/cancel`, { previewOnly: true }, auth)).json().cost);
    const beforeA = await cost(la.id, a.auth);
    const beforeB = await cost(lb.id, b.auth);

    const s = await h.post("/v1/sandbox/scenarios", { type: "rate_move", bps: -500 }, a.auth);
    expect(s.statusCode, s.body).toBe(201);
    expect(conforms("createScenario", s)).toMatchObject({ type: "rate_move", bps: -500 });
    // The customer sold USDC at 0.918 and the market now pays 5% less EURC: the lock is worth
    // more to them, so cancelling it costs more (the pool's loss on the unwind).
    expect(await cost(la.id, a.auth)).toBeGreaterThan(beforeA);
    expect(await cost(lb.id, b.auth)).toBe(beforeB);

    expect(
      (await h.post("/v1/sandbox/scenarios", { type: "rate_move", bps: 0 }, a.auth)).statusCode,
    ).toBe(400);
  });

  describe("partner markup (FeeRouter activation)", () => {
    const markupQuote = async (auth: Record<string, string>, customerId: string) =>
      h.post(
        "/v1/quotes",
        {
          pair: "USDC/EURC",
          side: "sell_base",
          usdcNotional: "10000000",
          tenorSeconds: 7 * 86_400,
          customerId,
          markupBps: 50,
        },
        auth,
      );

    it("activates the payout address on the sandbox's FeeRouter, so a markup quotes", async () => {
      const { auth, orgId } = await h.partner();
      const c = await approvedCustomer(auth);
      const before = await markupQuote(auth, c.id);
      expect(before.statusCode).toBe(422);
      expect(conforms("createQuote", before).code).toBe("PARTNER_NOT_ACTIVE");

      const payout = privateKeyToAddress(generatePrivateKey());
      const res = await h.post("/v1/sandbox/partner/activate", { payout }, auth);
      expect(res.statusCode, res.body).toBe(200);
      const body = conforms("activateSandboxPartner", res);
      const org = await h.db.organisation.findUniqueOrThrow({ where: { id: orgId } });
      expect(body).toMatchObject({ partnerId: org.partnerId, payout, active: true });
      expect(body.submitted).toHaveLength(1);
      expect(h.sandbox.activated.at(-1)).toEqual({ partnerId: org.partnerId, payout });
      const log = await h.db.auditLog.findFirst({
        where: { action: "sandbox.partner_activated", target: `organisation:${orgId}` },
      });
      expect(log?.after).toMatchObject({ partnerId: org.partnerId, payout });

      const after = await markupQuote(auth, c.id);
      expect(after.statusCode, after.body).toBe(201);
      expect(BigInt(conforms("createQuote", after).partnerMarkup)).toBeGreaterThan(0n);
    });

    it("pays the markup to the faucet wallet when no payout address is given", async () => {
      const { auth } = await h.partner();
      const res = await h.post("/v1/sandbox/partner/activate", {}, auth);
      expect(res.statusCode, res.body).toBe(200);
      expect(conforms("activateSandboxPartner", res).payout).toBe(h.sandbox.faucetAddress);
    });

    it("activates a sandbox sign-up's organisation straight away", async () => {
      const res = await h.post("/v1/sandbox/signup", { email: `dev+${Date.now()}@example.com` });
      expect(res.statusCode, res.body).toBe(201);
      const org = await h.db.organisation.findUniqueOrThrow({
        where: { id: res.json().organisationId },
      });
      expect(h.partners.has(org.partnerId)).toBe(true);
    });

    it("still signs up when activation fails, and answers NOT_AVAILABLE_IN_MODE without the key", async () => {
      const activate = h.sandbox.activatePartner;
      h.sandbox.activatePartner = async () => {
        throw new Error("execution reverted");
      };
      const signup = await h.post("/v1/sandbox/signup", { email: `dev+${Date.now()}@x.test` });
      expect(signup.statusCode, signup.body).toBe(201);
      const { auth } = await h.partner();
      const failed = await h.post("/v1/sandbox/partner/activate", {}, auth);
      expect(failed.statusCode).toBe(422);
      expect(conforms("activateSandboxPartner", failed).code).toBe("TRANSACTION_FAILED");

      // No key with FeeRouter's admin role (the hosted sandbox, or the main deployment).
      h.sandbox.activatePartner = null;
      const off = await h.post("/v1/sandbox/partner/activate", {}, auth);
      expect(off.statusCode).toBe(422);
      expect(conforms("activateSandboxPartner", off).code).toBe("NOT_AVAILABLE_IN_MODE");
      h.sandbox.activatePartner = activate;
    });
  });

  it("expires a quote early: it reads expired and cannot be locked", async () => {
    const { auth } = await h.partner();
    const c = await approvedCustomer(auth);
    const q = await quote(auth, c.id);
    const res = await h.post(`/v1/sandbox/quotes/${q.id}/expire`, undefined, auth);
    expect(res.statusCode, res.body).toBe(200);
    expect(conforms("expireQuote", res).status).toBe("expired");
    expect((await h.get(`/v1/quotes/${q.id}`, auth)).json().status).toBe("expired");
    const lock = await h.post("/v1/locks", { quoteId: q.id }, auth);
    expect(lock.statusCode).toBe(422);
    expect(lock.json().code).toBe("QUOTE_EXPIRED");
  });

  describe("customer tokens (the Lock button widget)", () => {
    const ORIGIN = "https://app.partner.test";

    it("quote and lock for one customer, from one origin; nothing else", async () => {
      const { auth } = await h.partner();
      const c = await approvedCustomer(auth);
      const other = await approvedCustomer(auth);
      const t = await h.post("/v1/customer-tokens", { customerId: c.id, origin: ORIGIN }, auth);
      expect(t.statusCode, t.body).toBe(201);
      const token = conforms("createCustomerToken", t).token as string;
      expect(token).toMatch(/^ct_test_/);
      const ct = { authorization: `Bearer ${token}`, origin: ORIGIN };

      const q = await quote(ct, c.id);
      const lock = await h.post("/v1/locks", { quoteId: q.id }, ct);
      expect(lock.statusCode, lock.body).toBe(201);
      expect((await h.get(`/v1/locks/${lock.json().id}`, ct)).statusCode).toBe(200);
      expect((await h.get(`/v1/quotes/${q.id}`, ct)).statusCode).toBe(200);
      expect(lock.headers["access-control-allow-origin"]).toBe(ORIGIN);

      // Another customer's quote, or any other route, is out of reach.
      const otherQuote = await quote(auth, other.id);
      expect((await h.get(`/v1/quotes/${otherQuote.id}`, ct)).statusCode).toBe(404);
      const forOther = await h.post(
        "/v1/quotes",
        {
          pair: "USDC/EURC",
          side: "sell_base",
          usdcNotional: "10000000",
          tenorSeconds: 604800,
          customerId: other.id,
        },
        ct,
      );
      expect(forOther.statusCode).toBe(404);
      expect((await h.get("/v1/customers", ct)).statusCode).toBe(403);
      expect(
        (await h.post("/v1/customer-tokens", { customerId: c.id, origin: ORIGIN }, ct)).statusCode,
      ).toBe(403);

      // From another origin, or once expired, the token does nothing.
      expect(
        (await h.get(`/v1/quotes/${q.id}`, { ...ct, origin: "https://evil.test" })).statusCode,
      ).toBe(401);
      h.clock.advance(15 * 60_000);
      expect((await h.get(`/v1/quotes/${q.id}`, ct)).statusCode).toBe(401);
    });

    it("compares origins in their one spelling, and dies with the key that made it", async () => {
      const { cookie, orgId, auth } = await h.partner();
      const c = await approvedCustomer(auth);
      const made = await h.post(
        "/v1/api-keys",
        { name: "widget server", scopes: ["read", "quote", "lock"] },
        { cookie, "weaveos-organisation": orgId },
      );
      const key = made.json() as { id: string; secret: string };
      const t = await h.post(
        "/v1/customer-tokens",
        { customerId: c.id, origin: "https://App.Partner.test:443" },
        { authorization: `Bearer ${key.secret}` },
      );
      expect(t.statusCode, t.body).toBe(201);
      expect(t.json().origin).toBe(ORIGIN);
      const ct = { authorization: `Bearer ${t.json().token as string}` };
      const q = await quote(auth, c.id);
      expect((await h.get(`/v1/quotes/${q.id}`, { ...ct, origin: ORIGIN })).statusCode).toBe(200);
      // The same origin spelt another way is the same origin.
      expect(
        (await h.get(`/v1/quotes/${q.id}`, { ...ct, origin: "https://APP.partner.test:443" }))
          .statusCode,
      ).toBe(200);
      // Not an origin at all: refused at creation.
      const bad = await h.post(
        "/v1/customer-tokens",
        { customerId: c.id, origin: "app.partner.test" },
        auth,
      );
      expect(bad.statusCode).toBe(400);
      expect(conforms("createCustomerToken", bad).field).toBe("origin");

      // Revoking the key stops the tokens it handed out.
      const revoked = await h.app.inject({
        method: "DELETE",
        url: `/v1/api-keys/${key.id}`,
        headers: { cookie, "weaveos-organisation": orgId },
      });
      expect(revoked.statusCode).toBe(200);
      const after = await h.get(`/v1/quotes/${q.id}`, { ...ct, origin: ORIGIN });
      expect(after.statusCode).toBe(401);
      expect(conforms("getQuote", after).code).toBe("UNAUTHORIZED");
    });

    it("answers browser preflights for the widget's routes and the docs site", async () => {
      const pre = await h.app.inject({
        method: "OPTIONS",
        url: "/v1/quotes",
        headers: { origin: ORIGIN, "access-control-request-method": "POST" },
      });
      expect(pre.statusCode).toBe(204);
      expect(pre.headers["access-control-allow-origin"]).toBe(ORIGIN);
      expect(String(pre.headers["access-control-allow-headers"])).toMatch(/Idempotency-Key/);

      const notWidget = await h.app.inject({
        method: "OPTIONS",
        url: "/v1/customers",
        headers: { origin: ORIGIN, "access-control-request-method": "GET" },
      });
      expect(notWidget.headers["access-control-allow-origin"]).toBeUndefined();
      const docs = await h.app.inject({
        method: "OPTIONS",
        url: "/v1/customers",
        headers: { origin: "https://docs.test", "access-control-request-method": "GET" },
      });
      expect(docs.headers["access-control-allow-origin"]).toBe("https://docs.test");
    });
  });
});

describe.skipIf(!url)("/v1 sandbox tools outside the sandbox", { timeout: 60_000 }, () => {
  let h: Harness;
  beforeAll(() => {
    h = harness({ env: "production" });
  });
  afterAll(() => h.close());

  // Decision (2026-12-03): 422 NOT_AVAILABLE_IN_MODE, not 404. The route exists; it is the
  // environment that refuses, and the code says so in every SDK.
  it("answers 422 NOT_AVAILABLE_IN_MODE on every sandbox route", async () => {
    const { auth } = await h.partner();
    const calls = [
      h.post("/v1/sandbox/signup", { email: "dev@example.com" }),
      h.post("/v1/sandbox/faucet", { customerId: "00000000-0000-4000-8000-000000000000" }, auth),
      h.post("/v1/sandbox/partner/activate", {}, auth),
      h.post(
        "/v1/sandbox/locks/00000000-0000-4000-8000-000000000000/advance",
        { to: "maturity" },
        auth,
      ),
      h.post("/v1/sandbox/scenarios", { type: "rate_move", bps: 100 }, auth),
      h.post("/v1/sandbox/quotes/00000000-0000-4000-8000-000000000000/expire", {}, auth),
    ];
    for (const res of await Promise.all(calls)) {
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().code).toBe("NOT_AVAILABLE_IN_MODE");
    }
  });
});
