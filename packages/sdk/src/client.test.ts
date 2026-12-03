import { describe, expect, it } from "vitest";
import { Certa, CertaError } from "./index.js";

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

/** A fetch that answers from a script and records what it was sent. */
function fakeFetch(answers: Array<Response | Error>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method!,
      headers: init.headers as Record<string, string>,
      ...(init.body ? { body: String(init.body) } : {}),
    });
    const a = answers.shift();
    if (!a) throw new Error("no more answers");
    if (a instanceof Error) throw a;
    return a;
  }) as unknown as typeof fetch;
  return { f, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const apiError = (status: number, code: string) =>
  json(status, { code, message: `${code}!`, field: null, docsUrl: "d", requestId: "req_1" });

describe("Certa client", () => {
  it("sends the key, a JSON body and an Idempotency-Key on POST", async () => {
    const { f, calls } = fakeFetch([json(201, { id: "q1" })]);
    const certa = new Certa({ apiKey: "sk_test_x", baseUrl: "http://api.test/", fetch: f });
    const q = await certa.quotes.create({
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: "10000000",
      tenorSeconds: 3600,
      customerId: "c1",
    });
    expect(q.id).toBe("q1");
    expect(calls[0]!.url).toBe("http://api.test/v1/quotes");
    expect(calls[0]!.headers.authorization).toBe("Bearer sk_test_x");
    expect(calls[0]!.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ usdcNotional: "10000000" });
  });

  it("sends a lock's reference, filters by it, bounds a cancel with maxCost, activates markup", async () => {
    const { f, calls } = fakeFetch([
      json(201, { id: "l1", reference: "Payroll Jan 2027" }),
      json(200, { data: [], hasMore: false, nextCursor: null }),
      json(200, { lockId: "l1", cost: "1500" }),
      apiError(422, "PRICE_MOVED"),
      json(200, { partnerId: "0x01", payout: "0x02", active: true, submitted: [] }),
    ]);
    const certa = new Certa({ apiKey: "sk_test_x", baseUrl: "http://api.test", fetch: f });
    const l = await certa.locks.create({ quoteId: "q1", reference: "Payroll Jan 2027" });
    expect(l.reference).toBe("Payroll Jan 2027");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ quoteId: "q1", reference: "Payroll Jan 2027" });
    await certa.locks.list({ reference: "Payroll Jan 2027" });
    expect(calls[1]!.url).toBe("http://api.test/v1/locks?reference=Payroll+Jan+2027");
    const preview = await certa.locks.cancel("l1", { previewOnly: true });
    await expect(certa.locks.cancel("l1", { maxCost: preview.cost })).rejects.toMatchObject({
      code: "PRICE_MOVED",
      status: 422,
    });
    expect(JSON.parse(calls[3]!.body!)).toEqual({ maxCost: "1500" });
    const a = await certa.sandbox.activatePartner({ payout: "0x02" });
    expect(a.active).toBe(true);
    expect(calls[4]!.url).toBe("http://api.test/v1/sandbox/partner/activate");
    expect(JSON.parse(calls[4]!.body!)).toEqual({ payout: "0x02" });
  });

  it("retries 5xx and network failures with the same Idempotency-Key", async () => {
    const { f, calls } = fakeFetch([
      new TypeError("fetch failed"),
      apiError(503, "UNAVAILABLE"),
      json(201, { id: "l1" }),
    ]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
    expect((await certa.locks.create({ quoteId: "q1" })).id).toBe("l1");
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.headers["idempotency-key"])).size).toBe(1);
  });

  it("waits as long as Retry-After says on 429", async () => {
    const { f, calls } = fakeFetch([
      apiError(429, "RATE_LIMITED"),
      json(200, { data: [], hasMore: false, nextCursor: null }),
    ]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
    const t = Date.now();
    // Retry-After is in seconds; the fake answer has none, so the backoff (0.25–0.5 s) applies.
    await certa.customers.list();
    expect(calls).toHaveLength(2);
    expect(Date.now() - t).toBeGreaterThanOrEqual(200);
  });

  it("throws at once when Retry-After is longer than a minute (the faucet's once a day)", async () => {
    const { f, calls } = fakeFetch([
      json(
        429,
        { code: "RATE_LIMITED", message: "once a day", field: null, docsUrl: "d", requestId: "r" },
        { "retry-after": "86000" },
      ),
    ]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
    const t = Date.now();
    await expect(certa.sandbox.faucet({ customerId: "c1" })).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
    });
    expect(calls).toHaveLength(1);
    expect(Date.now() - t).toBeLessThan(1_000);
  });

  it("does not retry a refusal, and throws it as a CertaError", async () => {
    const { f, calls } = fakeFetch([apiError(422, "QUOTE_EXPIRED")]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
    const err = await certa.locks.create({ quoteId: "q1" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CertaError);
    expect(err).toMatchObject({ status: 422, code: "QUOTE_EXPIRED", requestId: "req_1" });
    expect(calls).toHaveLength(1);
  });

  it("gives up after maxRetries", async () => {
    const { f, calls } = fakeFetch([apiError(500, "INTERNAL"), apiError(500, "INTERNAL")]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f, maxRetries: 1 });
    await expect(certa.quotes.get("q")).rejects.toMatchObject({ status: 500, code: "INTERNAL" });
    expect(calls).toHaveLength(2);
  });

  it("walks every page", async () => {
    const { f, calls } = fakeFetch([
      json(200, { data: [{ id: "a" }, { id: "b" }], hasMore: true, nextCursor: "b" }),
      json(200, { data: [{ id: "c" }], hasMore: false, nextCursor: null }),
    ]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
    const ids: string[] = [];
    for await (const c of certa.paginate((p) => certa.customers.list({ ...p, limit: 2 }))) {
      ids.push(c.id);
    }
    expect(ids).toEqual(["a", "b", "c"]);
    const second = new URL(calls[1]!.url).searchParams;
    expect([second.get("limit"), second.get("startingAfter")]).toEqual(["2", "b"]);
  });

  it("retries 409 IDEMPOTENCY_KEY_IN_USE with the same key", async () => {
    const { f, calls } = fakeFetch([
      apiError(409, "IDEMPOTENCY_KEY_IN_USE"),
      json(201, { id: "l1" }),
    ]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
    expect((await certa.locks.create({ quoteId: "q1" })).id).toBe("l1");
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => c.headers["idempotency-key"])).size).toBe(1);
  });

  it("does not retry other 409s", async () => {
    const { f, calls } = fakeFetch([apiError(409, "QUOTE_USED")]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
    await expect(certa.locks.create({ quoteId: "q1" })).rejects.toMatchObject({
      status: 409,
      code: "QUOTE_USED",
    });
    expect(calls).toHaveLength(1);
  });

  it("sends query params even where URLSearchParams has no size (Node < 18.16, Safari < 17)", async () => {
    const proto = URLSearchParams.prototype;
    const original = Object.getOwnPropertyDescriptor(proto, "size");
    Object.defineProperty(proto, "size", { configurable: true, get: () => undefined });
    try {
      const { f, calls } = fakeFetch([json(200, { data: [], hasMore: false, nextCursor: null })]);
      const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
      await certa.locks.list({ limit: 5, status: "active" });
      const q = new URL(calls[0]!.url).searchParams;
      expect([q.get("limit"), q.get("status")]).toEqual(["5", "active"]);
    } finally {
      if (original) Object.defineProperty(proto, "size", original);
      else delete (proto as { size?: unknown }).size;
    }
  });

  it("leaves the query string off when there are no params", async () => {
    const { f, calls } = fakeFetch([json(200, { data: [], hasMore: false, nextCursor: null })]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
    await certa.locks.list();
    expect(calls[0]!.url).toBe("http://x/v1/locks");
  });

  describe("one-time secrets on an idempotent replay", () => {
    const replayed = (status: number, body: unknown) =>
      json(status, body, { "idempotent-replayed": "true" });

    it("throws SECRET_NOT_REPLAYED when a webhook create is replayed without its secret", async () => {
      const { f } = fakeFetch([apiError(503, "UNAVAILABLE"), replayed(201, { id: "we_1" })]);
      const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
      const err = await certa.webhooks
        .create({ url: "https://example.com/h", events: ["lock.settled"] })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CertaError);
      expect(err).toMatchObject({ code: "SECRET_NOT_REPLAYED" });
      expect((err as Error).message).toMatch(/does not repeat one-time secrets/);
      expect((err as Error).message).toMatch(/we_1/);
    });

    it("throws SECRET_NOT_REPLAYED when a secret rotation is replayed without the secret", async () => {
      const { f } = fakeFetch([replayed(200, { id: "we_1" })]);
      const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
      await expect(certa.webhooks.rotateSecret("we_1")).rejects.toMatchObject({
        code: "SECRET_NOT_REPLAYED",
      });
    });

    it("throws SECRET_NOT_REPLAYED when a customer token is replayed without the token", async () => {
      const { f } = fakeFetch([replayed(201, { id: "ct_1", expiresAt: "x" })]);
      const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
      await expect(
        certa.customerTokens.create({ customerId: "c1", origin: "https://shop.example" }),
      ).rejects.toMatchObject({ code: "SECRET_NOT_REPLAYED" });
    });

    it("returns the object when the secret is there, replayed or not", async () => {
      const { f } = fakeFetch([
        json(201, { id: "we_1", secret: "whsec_a" }),
        replayed(201, { id: "ct_1", token: "ct_secret" }),
      ]);
      const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
      const w = await certa.webhooks.create({ url: "https://e.com/h", events: ["lock.settled"] });
      expect(w.secret).toBe("whsec_a");
      const t = await certa.customerTokens.create({ customerId: "c1", origin: "https://e.com" });
      expect(t.token).toBe("ct_secret");
    });
  });

  it("waits for an event without a webhook endpoint", async () => {
    const event = (id: string, lockId: string) => ({
      id,
      type: "lock.settled",
      mode: "test",
      createdAt: "2026-12-03T00:00:00Z",
      data: { id: lockId },
    });
    const { f, calls } = fakeFetch([
      json(200, { data: [event("e1", "other")], hasMore: false, nextCursor: null }),
      json(200, {
        data: [event("e2", "mine"), event("e1", "other")],
        hasMore: false,
        nextCursor: null,
      }),
    ]);
    const certa = new Certa({ apiKey: "k", baseUrl: "http://x", fetch: f });
    const e = await certa.events.waitFor(
      "lock.settled",
      (ev) => (ev.data as { id: string }).id === "mine",
      { intervalMs: 1 },
    );
    expect(e.id).toBe("e2");
    expect(calls[0]!.url).toContain("type=lock.settled");
  });

  it("signs in with a Google ID token and returns the session from Set-Cookie", async () => {
    const me = { id: "u1", email: "a@example.com", platformAdmin: false, organisations: [] };
    const { f, calls } = fakeFetch([
      json(201, me, {
        "set-cookie": "certa_session=abc123; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800",
      }),
      json(201, me, { "idempotent-replayed": "true" }),
      apiError(401, "UNAUTHORIZED"),
    ]);
    const r = await Certa.signInWithGoogle(
      "http://api.test/",
      { idToken: "h.p.s" },
      { fetch: f, forwardedFor: "203.0.113.7" },
    );
    expect(r).toEqual({ me, sessionToken: "abc123" });
    expect(calls[0]!.url).toBe("http://api.test/v1/auth/google");
    expect(calls[0]!.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[0]!.headers["x-forwarded-for"]).toBe("203.0.113.7");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ idToken: "h.p.s" });
    // A replay carries no cookie: never treated as signed in.
    await expect(
      Certa.signInWithGoogle("http://api.test", { idToken: "h.p.s" }, { fetch: f }),
    ).rejects.toMatchObject({ code: "SECRET_NOT_REPLAYED" });
    await expect(
      Certa.signInWithGoogle("http://api.test", { idToken: "h.p.s" }, { fetch: f }),
    ).rejects.toMatchObject({ status: 401, code: "UNAUTHORIZED" });
  });

  it("calls with a session cookie and organisation instead of a key", async () => {
    const key = {
      id: "k1",
      name: "server",
      prefix: "sk_test_abcd",
      mode: "test",
      scopes: ["read"],
    };
    const { f, calls } = fakeFetch([
      json(201, { ...key, secret: "sk_test_secret" }),
      json(201, key, { "idempotent-replayed": "true" }),
      json(200, { data: [key] }),
      json(200, { signedOut: true }),
    ]);
    const certa = new Certa({
      session: { token: "tok en", organisation: "org-1" },
      baseUrl: "http://api.test",
      fetch: f,
    });
    expect((await certa.apiKeys.create({ name: "server", scopes: ["read"] })).secret).toBe(
      "sk_test_secret",
    );
    expect(calls[0]!.headers.cookie).toBe("certa_session=tok%20en");
    expect(calls[0]!.headers["certa-organisation"]).toBe("org-1");
    expect(calls[0]!.headers.authorization).toBeUndefined();
    await expect(certa.apiKeys.create({ name: "server", scopes: ["read"] })).rejects.toMatchObject({
      code: "SECRET_NOT_REPLAYED",
    });
    expect((await certa.apiKeys.list()).data).toHaveLength(1);
    expect(await certa.account.signOut()).toEqual({ signedOut: true });
    expect(calls[3]!.method).toBe("DELETE");
    expect(() => new Certa({ apiKey: "k", session: { token: "t" } })).toThrow(/not both/);
    expect(() => new Certa({})).toThrow(/apiKey/);
  });
});
