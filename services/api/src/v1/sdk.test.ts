/**
 * The TypeScript SDK against the real /v1 routes: the Quickstart's path from a sandbox key to
 * a settled lock, with the indexer's steps done by hand (no chain in this test).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { WeaveOS, WeaveOSError } from "@weaveos/sdk";
import { linkLockChange } from "@certa/platform";
import { activateLock, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

/** fetch over Fastify's inject: the SDK talks to the app without a socket. */
function injectFetch(h: Harness): typeof fetch {
  return (async (input: string, init: RequestInit = {}) => {
    const u = new URL(input);
    const res = await h.app.inject({
      method: (init.method ?? "GET") as "GET",
      url: `${u.pathname}${u.search}`,
      headers: init.headers as Record<string, string>,
      ...(init.body ? { payload: String(init.body) } : {}),
    });
    return new Response(res.statusCode === 204 ? null : res.body, {
      status: res.statusCode,
      headers: res.headers as Record<string, string>,
    });
  }) as unknown as typeof fetch;
}

describe.skipIf(!url)("@weaveos/sdk against /v1", { timeout: 60_000 }, () => {
  let h: Harness;
  beforeAll(() => {
    h = harness();
  });
  afterAll(() => h.close());

  it("goes from a sandbox key to a settled lock", async () => {
    const fetch = injectFetch(h);
    const account = await WeaveOS.signup(
      "http://api.test",
      { email: "sdk@example.com" },
      { fetch },
    );
    const certa = new WeaveOS({
      apiKey: account.apiKey.secret!,
      baseUrl: "http://api.test",
      fetch,
    });

    const customer = await certa.customers.create({
      name: "Acme GmbH",
      country: "DE",
      wallets: [],
      managedWallet: true,
    });
    await certa.customers.startKyb(customer.id, { company: "Acme GmbH", country: "DE" });
    // What the keeper does once the mock provider approves.
    await h.db.customer.update({ where: { id: customer.id }, data: { kybStatus: "approved" } });
    expect((await certa.customers.waitForKyb(customer.id, { intervalMs: 1 })).kybStatus).toBe(
      "approved",
    );
    const grant = await certa.sandbox.faucet({ customerId: customer.id });
    expect(grant.usdc).toBe("15000000");

    const quote = await certa.quotes.create({
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: "10000000",
      tenorSeconds: 3600,
      customerId: customer.id,
    });
    const lock = await certa.locks.create({ quoteId: quote.id, execution: "managed" });
    expect(lock.submitted.length).toBeGreaterThan(0);
    const { onchainId } = await activateLock(h, lock.id); // the indexer sees LockCreated
    expect((await certa.locks.waitFor(lock.id, ["active"], { intervalMs: 1 })).status).toBe(
      "active",
    );

    await expect(certa.locks.settle(lock.id, { execution: "managed" })).rejects.toMatchObject({
      code: "WRONG_STATE",
    });
    const moved = await certa.sandbox.advance(lock.id, "maturity");
    expect(Date.parse(moved.maturity)).toBeLessThanOrEqual(h.clock.now().getTime());
    await certa.locks.settle(lock.id, { execution: "managed" });

    // The indexer sees LockClosed(Settled).
    const m = await h.db.lock.update({
      where: { chainId_onchainId: { chainId: h.config.chain.id, onchainId: onchainId.toString() } },
      data: { status: "settled", closedAt: h.clock.now() },
    });
    await linkLockChange(
      h.db,
      { kind: "closed", mirrorId: m.id, status: "settled" },
      h.clock.now(),
    );
    const settled = await certa.events.waitFor(
      "lock.settled",
      (e) => (e.data as { id: string }).id === lock.id,
      { intervalMs: 1, timeoutMs: 5_000 },
    );
    expect(settled.data).toMatchObject({ id: lock.id, status: "settled" });

    const err = await certa.quotes.get("00000000-0000-4000-8000-000000000000").catch((e) => e);
    expect(err).toBeInstanceOf(WeaveOSError);
    expect(err).toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("window locks: quote with a window, travel to it, draw down, list the drawdowns", async () => {
    const fetch = injectFetch(h);
    const account = await WeaveOS.signup(
      "http://api.test",
      { email: "sdk-window@example.com" },
      { fetch },
    );
    const certa = new WeaveOS({
      apiKey: account.apiKey.secret!,
      baseUrl: "http://api.test",
      fetch,
    });
    const customer = await certa.customers.create({
      name: "Acme GmbH",
      country: "DE",
      wallets: [],
      managedWallet: true,
    });
    await h.db.customer.update({ where: { id: customer.id }, data: { kybStatus: "approved" } });
    const quote = await certa.quotes.create({
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: "10000000",
      tenorSeconds: 7 * 86_400,
      windowStart: new Date(h.clock.now().getTime() + 86_400_000).toISOString(),
      customerId: customer.id,
    });
    expect(quote.windowStart).not.toBeNull();
    const lock = await certa.locks.create({ quoteId: quote.id, execution: "managed" });
    await activateLock(h, lock.id);
    const opened = await certa.sandbox.advance(lock.id, "window_start");
    expect(Date.parse(opened.window!.windowStart)).toBeLessThanOrEqual(h.clock.now().getTime());
    const d = await certa.locks.drawdown(lock.id, { usdcAmount: "4000000", execution: "managed" });
    expect(d.remaining.usdcNotional).toBe("6000000");
    expect(d.submitted).toHaveLength(2);
    expect((await certa.locks.drawdowns(lock.id)).data).toEqual([]); // until the indexer sees it
  });

  it("runs a hedge rule: create, run-next, read the runs, pause and archive", async () => {
    const fetch = injectFetch(h);
    const account = await WeaveOS.signup(
      "http://api.test",
      { email: "rules@example.com" },
      { fetch },
    );
    const certa = new WeaveOS({
      apiKey: account.apiKey.secret!,
      baseUrl: "http://api.test",
      fetch,
    });
    const customer = await certa.customers.create({
      name: "Acme GmbH",
      country: "DE",
      wallets: [],
      managedWallet: true,
    });
    await h.db.customer.update({ where: { id: customer.id }, data: { kybStatus: "approved" } });
    const rule = await certa.hedgeRules.create({
      customerId: customer.id,
      name: "Payroll",
      pair: "USDC/EURC",
      side: "sell_base",
      amount: "10000000",
      amountCurrency: "USDC",
      hedgeBps: 7000,
      cadence: { type: "monthly", dayOfMonth: 25, hourUtc: 9 },
      tenorSeconds: 30 * 86_400,
    });
    expect(rule.status).toBe("active");
    const run = await certa.sandbox.runHedgeRuleNext(rule.id);
    expect(run).toMatchObject({ outcome: "ok", usdcNotional: "7000000", ruleId: rule.id });
    expect((await certa.locks.get(run.lockId!)).maturity).toBe(rule.nextPaymentAt);
    expect((await certa.hedgeRules.runs(rule.id)).data.map((r) => r.id)).toEqual([run.id]);
    expect((await certa.hedgeRules.pause(rule.id)).status).toBe("paused");
    expect((await certa.hedgeRules.list({ status: "paused" })).data.map((r) => r.id)).toEqual([
      rule.id,
    ]);
    expect((await certa.hedgeRules.archive(rule.id)).status).toBe("archived");
  });

  it("signs in with Google, makes an organisation and manages its keys with the session", async () => {
    const fetch = injectFetch(h);
    const idToken = await h.googleIdToken();
    const { me, sessionToken } = await WeaveOS.signInWithGoogle(
      "http://api.test",
      { idToken },
      { fetch },
    );
    expect(me.organisations).toEqual([]);
    const user = new WeaveOS({
      session: { token: sessionToken },
      baseUrl: "http://api.test",
      fetch,
    });
    const org = await user.account.createOrganisation({ name: "Google partner" });
    expect((await user.account.me()).organisations.map((o) => o.id)).toEqual([org.id]);

    const inOrg = new WeaveOS({
      session: { token: sessionToken, organisation: org.id },
      baseUrl: "http://api.test",
      fetch,
    });
    const key = await inOrg.apiKeys.create({ name: "server", scopes: ["read", "quote"] });
    expect(key.secret).toMatch(/^sk_test_/);
    // The new key works (and, being a key, could never reach apiKeys: account.test.ts).
    const byKey = new WeaveOS({ apiKey: key.secret, baseUrl: "http://api.test", fetch });
    await byKey.limits.get();
    expect((await inOrg.apiKeys.list()).data.map((k) => k.id)).toEqual([key.id]);
    expect((await inOrg.apiKeys.revoke(key.id)).revokedAt).not.toBeNull();
    await expect(byKey.limits.get()).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    await inOrg.account.signOut();
    await expect(user.account.me()).rejects.toMatchObject({ status: 401 });
  });
});
