/**
 * Decision P4: a platform admin acting for another organisation (Certa-On-Behalf-Of) is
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
    admin = { email, headers: { cookie, "certa-on-behalf-of": p.orgId } };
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
      "certa-organisation": p.orgId,
    });
    expect(member.statusCode).toBe(200);
    expect(await reads(`organisation:${p.orgId}/v1/customers/${c.id}`)).toHaveLength(0);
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
