/**
 * Waitlists and demo requests from the website and apps (Phase 6, decision W8): the public
 * POST /v1/site/interest, and the admin list that reads them back.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { ADMIN_TOKEN, conforms, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;
const admin = { authorization: `Bearer ${ADMIN_TOKEN}` };
const HOUR = 3_600_000;

interface Row {
  id: string;
  kind: string;
  email: string;
  company: string | null;
  volume: string | null;
  message: string | null;
  locale: string | null;
  source: string | null;
  createdAt: string;
}

describe.skipIf(!url)("/v1/site/interest", { timeout: 60_000 }, () => {
  let h: Harness;
  beforeAll(() => {
    h = harness();
  });
  afterAll(() => h.close());

  /** Each test starts a fresh hour, so the per-address limit never carries over. */
  const freshHour = () => h.clock.advance(HOUR + 1_000);

  it("stores a request, email in lower case, and answers 202, the same for a repeat", async () => {
    freshHour();
    const email = `Ops+${randomUUID()}@Example.com`;
    const body = {
      kind: "runway",
      email,
      company: "Acme Payments",
      volume: "$1M–$10M / month",
      message: "We pay suppliers in EUR every week.",
      locale: "en-GB",
      source: "/crypto-companies",
    };
    const res = await h.post("/v1/site/interest", body);
    expect(res.statusCode, res.body).toBe(202);
    expect(conforms("createSiteInterest", res)).toEqual({ received: true });

    const rows = await h.db.siteInterest.findMany({ where: { email: email.toLowerCase() } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "runway",
      email: email.toLowerCase(),
      company: "Acme Payments",
      volume: "$1M–$10M / month",
      message: "We pay suppliers in EUR every week.",
      locale: "en-GB",
      source: "/crypto-companies",
    });

    // Asking again gives nothing away: the same answer, kept as a second request.
    const again = await h.post("/v1/site/interest", { kind: "pool", email });
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ received: true });
    expect(await h.db.siteInterest.count({ where: { email: email.toLowerCase() } })).toBe(2);
  });

  it("works with only a kind and an email, for every kind", async () => {
    freshHour();
    for (const kind of ["runway", "pool", "demo", "partners"]) {
      const res = await h.post("/v1/site/interest", { kind, email: `${kind}@example.com` });
      expect(res.statusCode, `${kind}: ${res.body}`).toBe(202);
    }
  });

  it("refuses an invalid request with 400", async () => {
    freshHour();
    const bad: Array<[unknown, string]> = [
      [{ email: "a@example.com" }, "kind"],
      [{ kind: "runway" }, "email"],
      [{ kind: "lottery", email: "a@example.com" }, "kind"],
      [{ kind: "demo", email: "not an email" }, "email"],
      [{ kind: "demo", email: `${"a".repeat(250)}@example.com` }, "email"],
      [{ kind: "demo", email: "a@example.com", company: "" }, "company"],
      [{ kind: "demo", email: "a@example.com", company: "x".repeat(201) }, "company"],
      [{ kind: "demo", email: "a@example.com", volume: "x".repeat(101) }, "volume"],
      [{ kind: "demo", email: "a@example.com", message: "x".repeat(2001) }, "message"],
      [{ kind: "demo", email: "a@example.com", locale: "x".repeat(36) }, "locale"],
      [{ kind: "demo", email: "a@example.com", source: "x".repeat(201) }, "source"],
    ];
    for (const [body, field] of bad) {
      const res = await h.post("/v1/site/interest", body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      const err = conforms("createSiteInterest", res);
      expect(err.code).toBe("INVALID_REQUEST");
      expect(err.field, JSON.stringify(body)).toBe(field);
    }
  });

  it("refuses a field it does not know", async () => {
    freshHour();
    const res = await h.post("/v1/site/interest", {
      kind: "demo",
      email: "a@example.com",
      phone: "+44 20 7946 0000",
    });
    expect(res.statusCode).toBe(400);
    expect(conforms("createSiteInterest", res).field).toBe("phone");
  });

  it("allows 10 an hour from one address, then 429 with Retry-After", async () => {
    freshHour();
    const tag = randomUUID();
    const email = (i: number) => `n${i}+${tag}@example.com`;
    for (let i = 0; i < 10; i++) {
      const res = await h.post("/v1/site/interest", { kind: "demo", email: email(i) });
      expect(res.statusCode, `request ${i + 1}`).toBe(202);
    }
    h.clock.advance(60_000);
    const res = await h.post("/v1/site/interest", { kind: "demo", email: email(10) });
    expect(res.statusCode).toBe(429);
    expect(conforms("createSiteInterest", res).code).toBe("RATE_LIMITED");
    // The oldest of the ten leaves the window 59 minutes from now.
    expect(res.headers["retry-after"]).toBe(String(59 * 60));
    expect(await h.db.siteInterest.count({ where: { email: email(10) } })).toBe(0);

    h.clock.advance(59 * 60_000);
    const later = await h.post("/v1/site/interest", { kind: "demo", email: email(10) });
    expect(later.statusCode).toBe(202);
  });

  it("counts an IPv6 client by its /64, not by each address in it", async () => {
    freshHour();
    const tag = randomUUID();
    const from = (remoteAddress: string, i: number) =>
      h.app.inject({
        method: "POST",
        url: "/v1/site/interest",
        remoteAddress,
        payload: { kind: "demo", email: `v6-${i}+${tag}@example.com` },
        headers: { "idempotency-key": randomUUID() },
      });
    // Ten addresses of one /64: one client, so the eleventh request is refused.
    for (let i = 1; i <= 10; i++) {
      expect((await from(`2001:db8:5:6::${i.toString(16)}`, i)).statusCode).toBe(202);
    }
    expect((await from("2001:db8:5:6:ffff::1", 11)).statusCode).toBe(429);
    // Another /64 is another client.
    expect((await from("2001:db8:5:7::1", 12)).statusCode).toBe(202);
  });

  it("may be called from any web origin", async () => {
    const res = await h.app.inject({
      method: "OPTIONS",
      url: "/v1/site/interest",
      headers: { origin: "https://certa.example", "access-control-request-method": "POST" },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("https://certa.example");
  });
});

describe.skipIf(!url)("GET /admin/site-interest", { timeout: 60_000 }, () => {
  let h: Harness;
  /** A kind of this run's own, so rows from other tests and runs never mix in. */
  let mine: string[];
  beforeAll(async () => {
    h = harness();
    const tag = randomUUID();
    // Written straight to the table, a second apart, so the order is certain.
    const base = Date.now() + 365 * 86_400_000;
    mine = [];
    for (let i = 0; i < 5; i++) {
      const row = await h.db.siteInterest.create({
        data: {
          kind: i % 2 === 0 ? "pool" : "partners",
          email: `list${i}+${tag}@example.com`,
          source: `/test/${tag}`,
          createdAt: new Date(base + i * 1_000),
        },
      });
      mine.push(row.id);
    }
    mine.reverse(); // newest first
  });
  afterAll(() => h.close());

  const list = (query: string, headers: Record<string, string> = admin) =>
    h.get(`/admin/site-interest${query}`, headers);

  it("refuses without the admin token", async () => {
    expect((await list("", {})).statusCode).toBe(401);
    expect((await list("", { authorization: "Bearer nope" })).statusCode).toBe(401);
  });

  it("lists newest first, a page at a time", async () => {
    const first = await list("?limit=2");
    expect(first.statusCode, first.body).toBe(200);
    const p1 = first.json() as { data: Row[]; nextCursor: string | null };
    expect(p1.data.map((r) => r.id)).toEqual(mine.slice(0, 2));
    expect(p1.data[0]).toEqual({
      id: mine[0],
      kind: "pool",
      email: expect.stringMatching(/^list4\+/),
      company: null,
      volume: null,
      message: null,
      locale: null,
      source: expect.stringMatching(/^\/test\//),
      createdAt: expect.stringMatching(/Z$/),
    });
    expect(p1.nextCursor).toEqual(expect.any(String));

    const p2 = (await list(`?limit=2&cursor=${p1.nextCursor}`)).json();
    expect(p2.data.map((r: Row) => r.id)).toEqual(mine.slice(2, 4));
    const p3 = (await list(`?limit=2&cursor=${p2.nextCursor}`)).json();
    expect(p3.data[0].id).toBe(mine[4]);
  });

  it("filters by kind", async () => {
    const res = await list("?kind=partners&limit=2");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: Row[]; nextCursor: string | null };
    expect(body.data.map((r) => r.id)).toEqual([mine[1], mine[3]]);
    expect(body.data.every((r) => r.kind === "partners")).toBe(true);
  });

  it("validates the query", async () => {
    for (const q of ["?limit=0", "?limit=201", "?kind=lottery", "?cursor=%%%", "?colour=red"]) {
      const res = await list(q);
      expect(res.statusCode, q).toBe(400);
      expect(res.json().error).toBe("INVALID_REQUEST");
    }
  });
});
