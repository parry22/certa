/**
 * Decision P4: a platform admin acting for another organisation (WeaveOS-On-Behalf-Of) is
 * audited on reads as well as writes, and KYB records who started it.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { conforms, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;
const WALLET = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";

describe.skipIf(!url)("/v1 audit of on-behalf-of access", { timeout: 60_000 }, () => {
  let h: Harness;
  let p: Awaited<ReturnType<Harness["partner"]>>;
  let admin: { email: string; headers: Record<string, string> };

  beforeAll(async () => {
    h = harness();
    p = await h.partner();
    const email = `admin+${randomUUID()}@example.com`;
    const cookie = await h.signIn(email);
    await h.db.appUser.update({ where: { email }, data: { platformAdmin: true } });
    admin = { email, headers: { cookie, "weaveos-on-behalf-of": p.orgId } };
  });
  afterAll(() => h.close());

  const customer = async () =>
    (
      await h.post("/v1/customers", { name: "Acme", country: "DE", wallets: [WALLET] }, p.auth)
    ).json() as { id: string };

  const reads = (target: string) =>
    h.db.auditLog.findMany({ where: { action: "on_behalf_of.read", target } });

  it("writes one audit row per read, naming the admin, the organisation and the resource", async () => {
    await customer();
    await customer();
    const list = await h.get("/v1/customers?limit=100", admin.headers);
    expect(list.statusCode, list.body).toBe(200);
    expect(conforms("listCustomers", list).data.length).toBeGreaterThanOrEqual(2);
    const listed = await reads(`organisation:${p.orgId}/v1/customers`);
    expect(listed).toHaveLength(1); // one row per request, not per item
    expect(listed[0]!.actor).toBe(`user:${admin.email} on behalf of organisation:${p.orgId}`);
    expect(listed[0]!.after).toMatchObject({ operationId: "listCustomers", status: 200 });

    const c = await customer();
    const one = await h.get(`/v1/customers/${c.id}`, admin.headers);
    expect(one.statusCode).toBe(200);
    expect(await reads(`organisation:${p.orgId}/v1/customers/${c.id}`)).toHaveLength(1);

    // A refused read is audited too: the attempt is what matters.
    const missing = randomUUID();
    expect((await h.get(`/v1/customers/${missing}`, admin.headers)).statusCode).toBe(404);
    const [miss] = await reads(`organisation:${p.orgId}/v1/customers/${missing}`);
    expect(miss!.after).toMatchObject({ operationId: "getCustomer", status: 404 });
  });

  it("does not audit an organisation reading its own data", async () => {
    const c = await customer();
    expect((await h.get(`/v1/customers/${c.id}`, p.auth)).statusCode).toBe(200);
    const member = await h.get(`/v1/customers/${c.id}`, {
      cookie: p.cookie,
      "weaveos-organisation": p.orgId,
    });
    expect(member.statusCode).toBe(200);
    expect(await reads(`organisation:${p.orgId}/v1/customers/${c.id}`)).toHaveLength(0);
  });

  it("audits every write on behalf of another organisation once, refusals included", async () => {
    const writes = (target: string) =>
      h.db.auditLog.findMany({ where: { action: "on_behalf_of.write", target } });
    const actor = `user:${admin.email} on behalf of organisation:${p.orgId}`;

    // A handler that audits its own change: that row only, not a second one from the router.
    const made = await h.post(
      "/v1/customers",
      { name: "Acme", country: "DE", wallets: [WALLET] },
      admin.headers,
    );
    expect(made.statusCode, made.body).toBe(201);
    const c = made.json() as { id: string };
    const [created] = await h.db.auditLog.findMany({
      where: { action: "customer.created", target: `customer:${c.id}` },
    });
    expect(created!.actor).toBe(actor);
    expect(await writes(`organisation:${p.orgId}/v1/customers`)).toHaveLength(0);

    // Handlers that do not audit (a quote, a sandbox expiry): the router writes the row.
    await h.db.customer.update({ where: { id: c.id }, data: { kybStatus: "approved" } });
    const body = {
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: "10000000",
      tenorSeconds: 7 * 86_400,
      customerId: c.id,
    };
    const q = await h.post("/v1/quotes", body, admin.headers);
    expect(q.statusCode, q.body).toBe(201);
    const [quoted] = await writes(`organisation:${p.orgId}/v1/quotes`);
    expect(quoted!.actor).toBe(actor);
    expect(quoted!.after).toMatchObject({ operationId: "createQuote", status: 201 });
    const quoteId = q.json().id as string;
    const expired = await h.post(`/v1/sandbox/quotes/${quoteId}/expire`, undefined, admin.headers);
    expect(expired.statusCode, expired.body).toBe(200);
    const path = `organisation:${p.orgId}/v1/sandbox/quotes/${quoteId}/expire`;
    expect(await writes(path)).toHaveLength(1);

    // A refused write: audited, though its transaction rolled back.
    const missing = randomUUID();
    const refused = await h.post("/v1/quotes", { ...body, customerId: missing }, admin.headers);
    expect(refused.statusCode).toBe(404);
    const rows = await writes(`organisation:${p.orgId}/v1/quotes`);
    expect(rows.map((r) => (r.after as { status: number }).status).sort()).toEqual([201, 404]);

    // The organisation's own writes are not on_behalf_of rows.
    expect((await h.post("/v1/quotes", body, p.auth)).statusCode).toBe(201);
    expect(await writes(`organisation:${p.orgId}/v1/quotes`)).toHaveLength(2);
  });

  it("records who started KYB: the acting principal, not only the customer", async () => {
    const own = await customer();
    expect(
      (await h.post(`/v1/customers/${own.id}/kyb`, { company: "Acme GmbH", country: "DE" }, p.auth))
        .statusCode,
    ).toBe(200);
    const key = await h.db.apiKey.findFirstOrThrow({ where: { organisationId: p.orgId } });
    const [byKey] = await h.db.auditLog.findMany({
      where: { action: "kyb.started", target: `customer:${own.id}` },
    });
    expect(byKey!.actor).toBe(`api_key:${key.id}`);

    const other = await customer();
    const res = await h.post(
      `/v1/customers/${other.id}/kyb`,
      { company: "Acme GmbH", country: "DE" },
      admin.headers,
    );
    expect(res.statusCode, res.body).toBe(200);
    const [byAdmin] = await h.db.auditLog.findMany({
      where: { action: "kyb.started", target: `customer:${other.id}` },
    });
    expect(byAdmin!.actor).toBe(`user:${admin.email} on behalf of organisation:${p.orgId}`);
  });
});
