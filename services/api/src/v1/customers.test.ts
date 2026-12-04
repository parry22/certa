import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { LOCAL_ENCRYPTION_KEY, SecretBox } from "@certa/platform";
import { privateKeyToAddress } from "viem/accounts";
import type { Hex } from "viem";
import { conforms, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

const A = "0x73cd7afa66062a63419ebbdc116db9bc981c9d0e"; // lower case on purpose
const A_CHECKSUM = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";

describe.skipIf(!url)("/v1 customers and KYB", { timeout: 30_000 }, () => {
  let h: Harness;
  let p: Awaited<ReturnType<Harness["partner"]>>;
  beforeAll(async () => {
    h = harness();
    p = await h.partner();
  });
  afterAll(() => h.close());

  it("creates a customer with checksummed wallets, and reads and lists it", async () => {
    const res = await h.post(
      "/v1/customers",
      { name: "Acme GmbH", country: "DE", wallets: [A], externalId: `acme-${randomUUID()}` },
      p.auth,
    );
    expect(res.statusCode).toBe(201);
    const c = conforms("createCustomer", res);
    expect(c).toMatchObject({
      mode: "test",
      wallets: [A_CHECKSUM],
      managedWallet: null,
      kybStatus: "not_started",
    });
    expect(conforms("getCustomer", await h.get(`/v1/customers/${c.id}`, p.auth))).toEqual(c);

    const dup = await h.post(
      "/v1/customers",
      { name: "Again", country: "DE", wallets: [A], externalId: c.externalId },
      p.auth,
    );
    expect(dup.statusCode).toBe(409);
    conforms("createCustomer", dup);
  });

  it("pages newest first with a cursor", async () => {
    const q = await h.partner();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await h.post(
        "/v1/customers",
        { name: `C${i}`, country: "FR", wallets: [A] },
        q.auth,
      );
      ids.push(r.json().id);
      h.clock.advance(1_000); // distinct createdAt, so "newest first" is the creation order
    }
    const first = conforms("listCustomers", await h.get("/v1/customers?limit=2", q.auth));
    expect(first.data.map((x: { id: string }) => x.id)).toEqual([ids[4], ids[3]]);
    expect(first).toMatchObject({ hasMore: true, nextCursor: ids[3] });
    const second = conforms(
      "listCustomers",
      await h.get(`/v1/customers?limit=2&startingAfter=${first.nextCursor}`, q.auth),
    );
    expect(second.data.map((x: { id: string }) => x.id)).toEqual([ids[2], ids[1]]);
    const last = conforms(
      "listCustomers",
      await h.get(`/v1/customers?limit=2&startingAfter=${second.nextCursor}`, q.auth),
    );
    expect(last).toMatchObject({ hasMore: false, nextCursor: null });
    expect(last.data.map((x: { id: string }) => x.id)).toEqual([ids[0]]);

    // Another partner's cursor is refused, and their customers are not visible.
    const other = await h.get(`/v1/customers?startingAfter=${ids[0]}`, p.auth);
    expect(other.statusCode).toBe(400);
    conforms("listCustomers", other);
    expect((await h.get(`/v1/customers/${ids[0]}`, p.auth)).statusCode).toBe(404);
    const bad = await h.get("/v1/customers?limit=500", q.auth);
    expect(bad.statusCode).toBe(400);
    expect(conforms("listCustomers", bad).field).toBe("limit");
  });

  it("holds a sandbox wallet for the customer, its key sealed", async () => {
    const res = await h.post(
      "/v1/customers",
      { name: "Managed Co", country: "NL", wallets: [A], managedWallet: true },
      p.auth,
    );
    const c = conforms("createCustomer", res);
    expect(c.managedWallet).toMatch(/^0x[0-9a-fA-F]{40}$/);
    const row = await h.db.customer.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.managedKeyCipher).not.toMatch(/^0x/);
    const key = new SecretBox(LOCAL_ENCRYPTION_KEY).open(row.managedKeyCipher!) as Hex;
    expect(privateKeyToAddress(key)).toBe(c.managedWallet);
    expect(res.body).not.toContain(key.slice(2));
  });

  it("starts KYB once and reports where it stands", async () => {
    const c = (
      await h.post("/v1/customers", { name: "KYB Co", country: "DE", wallets: [A] }, p.auth)
    ).json();
    const start = await h.post(
      `/v1/customers/${c.id}/kyb`,
      { company: "KYB Co GmbH", country: "DE" },
      p.auth,
    );
    expect(start.statusCode).toBe(200);
    expect(conforms("startKyb", start)).toMatchObject({ customerId: c.id, status: "pending" });
    const again = await h.post(
      `/v1/customers/${c.id}/kyb`,
      { company: "KYB Co GmbH", country: "DE" },
      p.auth,
    );
    expect(again.json().status).toBe("pending");
    expect(await h.db.kybCase.count({ where: { customerId: c.id } })).toBe(1);
    const missing = await h.post(
      `/v1/customers/${randomUUID()}/kyb`,
      { company: "X", country: "DE" },
      p.auth,
    );
    expect(missing.statusCode).toBe(404);
    conforms("startKyb", missing);
  });

  it("audits a customer token, never its value", async () => {
    const ORIGIN = "https://app.partner.test";
    const c = (
      await h.post("/v1/customers", { name: "Token Co", country: "DE", wallets: [A] }, p.auth)
    ).json();
    const res = await h.post("/v1/customer-tokens", { customerId: c.id, origin: ORIGIN }, p.auth);
    expect(res.statusCode, res.body).toBe(201);
    const t = conforms("createCustomerToken", res);
    const row = await h.db.customerToken.findFirstOrThrow({ where: { customerId: c.id } });
    const log = await h.db.auditLog.findFirstOrThrow({
      where: { target: `customer_token:${row.id}`, action: "customer_token.created" },
    });
    expect(log.after).toEqual({ customerId: c.id, origin: ORIGIN, expiresAt: t.expiresAt });
    expect(log.actor).toMatch(/^api_key:/);
    expect(JSON.stringify(log)).not.toContain(t.token.slice(8));
    expect(JSON.stringify(log)).not.toContain(row.hash);
  });

  it("needs the admin scope to create customers", async () => {
    const k = await h.post(
      "/v1/api-keys",
      { name: "quoter", scopes: ["read", "quote", "lock"] },
      { cookie: p.cookie, "weaveos-organisation": p.orgId },
    );
    const res = await h.post(
      "/v1/customers",
      { name: "X", country: "DE", wallets: [A] },
      { authorization: `Bearer ${k.json().secret}` },
    );
    expect(res.statusCode).toBe(403);
    conforms("createCustomer", res);
  });
});
