/**
 * Contract tests generated from the OpenAPI spec (Phase 4 acceptance). For every operation in
 * the spec:
 * - a happy path: a real request through the whole API answers with a documented 2xx and a
 *   body that matches its schema;
 * - an auth failure: the same request without credentials gets the documented 401;
 * - a validation failure: the same request made invalid gets the documented 400.
 * An operation added to the spec without a happy path here fails the suite.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { operations, type SpecOperation } from "@certa/api-spec";
import { emit } from "@certa/platform";
import { ADMIN_TOKEN, activateLock, conforms, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

const WALLET = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";
const OPS = operations();

interface Req {
  method: "GET" | "POST" | "DELETE";
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

/** Operations whose request has nothing a client could get wrong. */
const NOTHING_TO_VALIDATE = ["getMe", "deleteSession", "getSandboxMarket"];

/** The same request made invalid in the way the operation allows: undefined when it cannot be. */
function invalid(op: SpecOperation, r: Req): Req | undefined {
  const headers = { ...r.headers };
  if (op.hasBody) return { ...r, headers, body: [] };
  const [path, query = ""] = r.url.split("?");
  const pathParam = op.parameters.find((p) => p.in === "path");
  if (pathParam) {
    const base = op.path.replace(`{${pathParam.name}}`, "not-a-uuid");
    return { ...r, headers, url: query ? `${base}?${query}` : base };
  }
  const requiredQuery = op.parameters.find((p) => p.in === "query" && p.required);
  if (requiredQuery) {
    const q = new URLSearchParams(query);
    q.delete(requiredQuery.name);
    return { ...r, headers, url: `${path}?${q}` };
  }
  const queryParam = op.parameters.find(
    (p) => p.in === "query" && ["limit", "customerId"].includes(p.name),
  );
  if (queryParam) {
    const q = new URLSearchParams(query);
    q.set(queryParam.name, queryParam.name === "limit" ? "0" : "not-a-uuid");
    return { ...r, headers, url: `${path}?${q}` };
  }
  const requiredHeader = op.parameters.find(
    (p) => p.in === "header" && p.required && p.name !== "Idempotency-Key",
  );
  if (requiredHeader) {
    delete headers[requiredHeader.name.toLowerCase()];
    return { ...r, headers };
  }
  if (op.parameters.some((p) => p.name === "WeaveOS-On-Behalf-Of")) {
    return { ...r, headers: { ...headers, "weaveos-on-behalf-of": "not-a-uuid" } };
  }
  return undefined;
}

describe.skipIf(!url)("/v1 contract, generated from the spec", { timeout: 120_000 }, () => {
  let h: Harness;
  const happy = new Map<string, Req>();

  async function send(r: Req) {
    return h.app.inject({
      method: r.method,
      url: r.url,
      headers: r.method === "POST" ? { "idempotency-key": randomUUID(), ...r.headers } : r.headers,
      ...(r.body !== undefined ? { payload: r.body as object } : {}),
    });
  }

  /** Make the happy-path request for an operation, check it, keep it for the failure cases. */
  async function call(opId: string, r: Req) {
    const op = OPS.find((o) => o.operationId === opId)!;
    expect(op, opId).toBeDefined();
    expect(r.method.toLowerCase(), opId).toBe(op.method);
    const res = await send(r);
    expect(res.statusCode, `${opId}: ${res.body}`).toBeLessThan(300);
    expect(op.statuses, opId).toContain(String(res.statusCode));
    happy.set(opId, r);
    return { res, body: conforms(opId, res) };
  }

  beforeAll(() => {
    h = harness();
  });
  afterAll(() => h.close());

  it("has a happy path for every operation", async () => {
    // Account.
    const email = `dev+${randomUUID()}@example.com`;
    await call("requestMagicLink", {
      method: "POST",
      url: "/v1/auth/magic-link",
      headers: {},
      body: { email },
    });
    const token = /token=([A-Za-z0-9]+)/.exec(h.sent.at(-1)!.text)![1]!;
    const session = await call("createSession", {
      method: "POST",
      url: "/v1/auth/session",
      headers: {},
      body: { token },
    });
    const cookie = String(session.res.headers["set-cookie"]).split(";")[0]!;
    await call("createGoogleSession", {
      method: "POST",
      url: "/v1/auth/google",
      headers: {},
      body: { idToken: await h.googleIdToken() },
    });
    await call("getMe", { method: "GET", url: "/v1/me", headers: { cookie } });
    const org = await call("createOrganisation", {
      method: "POST",
      url: "/v1/organisations",
      headers: { cookie },
      body: { name: "Contract partner" },
    });
    const inOrg = { cookie, "weaveos-organisation": org.body.id as string };
    const key = await call("createApiKey", {
      method: "POST",
      url: "/v1/api-keys",
      headers: inOrg,
      body: { name: "server", scopes: ["read", "quote", "lock", "admin"] },
    });
    const auth = { authorization: `Bearer ${key.body.secret as string}` };
    await call("listApiKeys", { method: "GET", url: "/v1/api-keys", headers: inOrg });

    // Customers and KYB.
    const customer = await call("createCustomer", {
      method: "POST",
      url: "/v1/customers",
      headers: auth,
      body: { name: "Acme", country: "DE", wallets: [WALLET] },
    });
    const customerId = customer.body.id as string;
    await call("listCustomers", { method: "GET", url: "/v1/customers?limit=10", headers: auth });
    await call("getCustomer", { method: "GET", url: `/v1/customers/${customerId}`, headers: auth });
    await call("startKyb", {
      method: "POST",
      url: `/v1/customers/${customerId}/kyb`,
      headers: auth,
      body: { company: "Acme GmbH", country: "DE" },
    });
    // What the keeper does once the provider approves and setKyb has gone through.
    await h.db.customer.update({ where: { id: customerId }, data: { kybStatus: "approved" } });

    // Rates, limits and quotes.
    await call("getRates", {
      method: "GET",
      url: "/v1/rates?pair=USDC/EURC&side=sell_base&usdcNotional=1000000000&tenorSeconds=604800",
      headers: auth,
    });
    await call("getLimits", {
      method: "GET",
      url: `/v1/limits?customerId=${customerId}`,
      headers: auth,
    });
    const quote = await call("createQuote", {
      method: "POST",
      url: "/v1/quotes",
      headers: auth,
      body: {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "1000000000",
        tenorSeconds: 7 * 86_400,
        customerId,
      },
    });
    const quoteId = quote.body.id as string;
    await call("getQuote", { method: "GET", url: `/v1/quotes/${quoteId}`, headers: auth });

    // Locks.
    const lock = await call("createLock", {
      method: "POST",
      url: "/v1/locks",
      headers: auth,
      body: { quoteId },
    });
    const lockId = lock.body.id as string;
    await activateLock(h, lockId);
    await call("listLocks", { method: "GET", url: "/v1/locks?status=active", headers: auth });
    await call("getLock", { method: "GET", url: `/v1/locks/${lockId}`, headers: auth });
    await call("previewSettlement", {
      method: "GET",
      url: `/v1/locks/${lockId}/preview?marketRate=0.9`,
      headers: auth,
    });
    await call("cancelLock", {
      method: "POST",
      url: `/v1/locks/${lockId}/cancel`,
      headers: auth,
      body: { previewOnly: true },
    });

    // Window locks: a quote with a window, its lock, a drawdown and the list.
    const windowQuote = await call("createQuote", {
      method: "POST",
      url: "/v1/quotes",
      headers: auth,
      body: {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "1000000000",
        tenorSeconds: 7 * 86_400,
        windowStart: h.clock.now().toISOString(),
        customerId,
      },
    });
    const windowLock = await call("createLock", {
      method: "POST",
      url: "/v1/locks",
      headers: auth,
      body: { quoteId: windowQuote.body.id as string },
    });
    const windowLockId = windowLock.body.id as string;
    await activateLock(h, windowLockId);
    await call("createDrawdown", {
      method: "POST",
      url: `/v1/locks/${windowLockId}/drawdowns`,
      headers: auth,
      body: { usdcAmount: "250000000" },
    });
    await call("listDrawdowns", {
      method: "GET",
      url: `/v1/locks/${windowLockId}/drawdowns`,
      headers: auth,
    });

    // Customer tokens and the sandbox.
    await call("createCustomerToken", {
      method: "POST",
      url: "/v1/customer-tokens",
      headers: auth,
      body: { customerId, origin: "https://app.example.com" },
    });
    await call("sandboxSignup", {
      method: "POST",
      url: "/v1/sandbox/signup",
      headers: {},
      body: { email: `dev+${randomUUID()}@example.com` },
    });
    await call("createSiteInterest", {
      method: "POST",
      url: "/v1/site/interest",
      headers: {},
      body: { kind: "demo", email: `dev+${randomUUID()}@example.com`, company: "Acme" },
    });
    await call("sandboxFaucet", {
      method: "POST",
      url: "/v1/sandbox/faucet",
      headers: auth,
      body: { customerId },
    });
    await call("activateSandboxPartner", {
      method: "POST",
      url: "/v1/sandbox/partner/activate",
      headers: auth,
      body: {},
    });
    await call("createScenario", {
      method: "POST",
      url: "/v1/sandbox/scenarios",
      headers: auth,
      body: { type: "rate_move", bps: 100, durationSeconds: 60 },
    });
    const spareQuote = await call("createQuote", {
      method: "POST",
      url: "/v1/quotes",
      headers: auth,
      body: {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "1000000000",
        tenorSeconds: 7 * 86_400,
        customerId,
      },
    });
    await call("expireQuote", {
      method: "POST",
      url: `/v1/sandbox/quotes/${spareQuote.body.id as string}/expire`,
      headers: auth,
    });
    await call("advanceLock", {
      method: "POST",
      url: `/v1/sandbox/locks/${lockId}/advance`,
      headers: auth,
      body: { to: "maturity" },
    });

    // Hedge rules.
    const rule = await call("createHedgeRule", {
      method: "POST",
      url: "/v1/hedge-rules",
      headers: auth,
      body: {
        customerId,
        name: "Payroll",
        pair: "USDC/EURC",
        side: "sell_base",
        amount: "10000000",
        amountCurrency: "EURC",
        hedgeBps: 7000,
        cadence: { type: "monthly", dayOfMonth: 25, hourUtc: 9 },
        tenorSeconds: 30 * 86_400,
        execution: "notify",
      },
    });
    const ruleId = rule.body.id as string;
    await call("listHedgeRules", { method: "GET", url: "/v1/hedge-rules?limit=5", headers: auth });
    await call("getHedgeRule", { method: "GET", url: `/v1/hedge-rules/${ruleId}`, headers: auth });
    await call("updateHedgeRule", {
      method: "POST",
      url: `/v1/hedge-rules/${ruleId}`,
      headers: auth,
      body: { hedgeBps: 6000 },
    });
    await call("runHedgeRuleNext", {
      method: "POST",
      url: `/v1/sandbox/hedge-rules/${ruleId}/run-next`,
      headers: auth,
    });
    await call("listHedgeRuleRuns", {
      method: "GET",
      url: `/v1/hedge-rules/${ruleId}/runs`,
      headers: auth,
    });
    await call("archiveHedgeRule", {
      method: "DELETE",
      url: `/v1/hedge-rules/${ruleId}`,
      headers: auth,
    });

    // The simulated hedging market (operators only for changes) and the hedge report.
    await call("getSandboxMarket", { method: "GET", url: "/v1/sandbox/market", headers: {} });
    await call("setSandboxMarket", {
      method: "POST",
      url: "/v1/sandbox/market",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      body: { kind: "shock", eurMoveBps: 100, ttlSeconds: 60, actor: "contract" },
    });
    await call("getSandboxHedge", { method: "GET", url: "/v1/sandbox/hedge?limit=5", headers: {} });
    await call("getSandboxHedgeReport", {
      method: "GET",
      url: `/v1/sandbox/hedge/report?lock=${lockId}`,
      headers: {},
    });

    // Webhooks and events.
    const hook = await call("createWebhook", {
      method: "POST",
      url: "/v1/webhooks",
      headers: auth,
      body: { url: `http://127.0.0.1:9/hooks/${randomUUID()}`, events: ["lock.created"] },
    });
    const hookId = hook.body.id as string;
    await call("listWebhooks", { method: "GET", url: "/v1/webhooks", headers: auth });
    await call("rotateWebhookSecret", {
      method: "POST",
      url: `/v1/webhooks/${hookId}/rotate-secret`,
      headers: auth,
    });
    const eventId = await emit(
      h.db,
      {
        organisationId: org.body.id as string,
        mode: "test",
        type: "lock.created",
        data: { id: lockId },
      },
      h.clock.now(),
    );
    await call("listEvents", { method: "GET", url: "/v1/events?limit=5", headers: auth });
    await call("getEvent", { method: "GET", url: `/v1/events/${eventId}`, headers: auth });
    await call("replayEvent", {
      method: "POST",
      url: `/v1/events/${eventId}/replay`,
      headers: auth,
    });
    await call("listWebhookDeliveries", {
      method: "GET",
      url: `/v1/webhooks/${hookId}/deliveries?limit=5`,
      headers: auth,
    });
    await call("listEventDeliveries", {
      method: "GET",
      url: `/v1/events/${eventId}/deliveries`,
      headers: auth,
    });

    // Clean-up operations, while the session is still fresh (it lasts 7 days).
    await call("deleteWebhook", { method: "DELETE", url: `/v1/webhooks/${hookId}`, headers: auth });
    const spare = await send({
      method: "POST",
      url: "/v1/api-keys",
      headers: inOrg,
      body: { name: "spare", scopes: ["read"] },
    });
    await call("revokeApiKey", {
      method: "DELETE",
      url: `/v1/api-keys/${spare.json().id as string}`,
      headers: inOrg,
    });
    await call("deleteSession", { method: "DELETE", url: "/v1/auth/session", headers: { cookie } });

    // Settlement, once the lock has matured.
    h.clock.advance(Date.parse(quote.body.maturity as string) + 1_000 - h.clock.now().getTime());
    await call("settleLock", {
      method: "POST",
      url: `/v1/locks/${lockId}/settle`,
      headers: auth,
      body: {},
    });

    expect(OPS.map((o) => o.operationId).filter((id) => !happy.has(id))).toEqual([]);
  });

  describe.each(OPS.filter((o) => !o.public).map((o) => [o.operationId, o] as const))(
    "%s",
    (opId, op) => {
      it("refuses a request without credentials with 401", async () => {
        const r = happy.get(opId);
        expect(r, "no happy path ran").toBeDefined();
        const headers = Object.fromEntries(
          Object.entries(r!.headers).filter(([k]) => k !== "authorization" && k !== "cookie"),
        );
        const res = await send({ ...r!, headers });
        expect(res.statusCode).toBe(401);
        expect(op.statuses).toContain("401");
        expect(conforms(opId, res).code).toBe("UNAUTHORIZED");
      });
    },
  );

  describe.each(OPS.map((o) => [o.operationId, o] as const))("%s", (opId, op) => {
    it("refuses an invalid request with 400", async ({ skip }) => {
      const r = happy.get(opId);
      expect(r, "no happy path ran").toBeDefined();
      const bad = invalid(op, r!);
      if (!bad) {
        expect(NOTHING_TO_VALIDATE).toContain(opId);
        skip();
        return;
      }
      const res = await send(bad);
      expect(res.statusCode, res.body).toBe(400);
      expect(op.statuses).toContain("400");
      expect(conforms(opId, res).code).toBe("INVALID_REQUEST");
    });
  });
});
