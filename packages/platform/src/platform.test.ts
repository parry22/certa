import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { config } from "dotenv";
import { createDb, type PrismaClient } from "@certa/db";
import {
  Auth,
  AuthError,
  Idempotency,
  MemoryRequestLimiter,
  SecretBox,
  addressKey,
  backoffMs,
  canonicalJson,
  checkUrlShape,
  emit,
  isPublicAddress,
  keyMode,
  modeOf,
  newApiKey,
  newCustomerToken,
  normaliseOrigin,
  randomToken,
  requestHash,
  requireScope,
  safeError,
  secretBoxFor,
  send,
  sign,
  verify,
  type Db,
} from "./index.js";

config({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;
const T0 = new Date("2026-12-03T10:00:00.000Z");

describe("secrets", () => {
  it("seals and opens, and refuses a tampered or foreign secret", () => {
    const box = new SecretBox("ab".repeat(32));
    const sealed = box.seal("0xdeadbeef");
    expect(sealed).not.toContain("deadbeef");
    expect(box.open(sealed)).toBe("0xdeadbeef");
    const bad = sealed.slice(0, -2) + (sealed.endsWith("A") ? "BB" : "AA");
    expect(() => box.open(bad)).toThrow();
    expect(() => new SecretBox("cd".repeat(32)).open(sealed)).toThrow();
  });

  it("needs CERTA_ENCRYPTION_KEY outside local", () => {
    expect(() => secretBoxFor("sandbox", "")).toThrow(/CERTA_ENCRYPTION_KEY/);
    expect(secretBoxFor("local", "")).toBeInstanceOf(SecretBox);
  });

  it("makes base62 tokens of the asked length", () => {
    const t = randomToken(40);
    expect(t).toMatch(/^[0-9A-Za-z]{40}$/);
    expect(randomToken(40)).not.toBe(t);
  });
});

describe("API keys", () => {
  it("issues test keys everywhere but production", () => {
    expect(["local", "sandbox", "staging"].map(modeOf)).toEqual(["test", "test", "test"]);
    expect(modeOf("production")).toBe("live");
    const k = newApiKey("test");
    expect(k.secret).toMatch(/^sk_test_[A-Za-z0-9]{40}$/);
    expect(k.prefix).toBe(k.secret.slice(0, 12));
    expect(k.hash).not.toContain(k.secret.slice(8));
    expect(keyMode(k.secret)).toBe("test");
    expect(keyMode("sk_live_short")).toBeNull();
  });
});

describe("webhook signatures", () => {
  it("verifies within 5 minutes, with either secret during a rotation", () => {
    const body = '{"type":"lock.created"}';
    const header = sign(["whsec_old", "whsec_new"], body, T0);
    expect(verify("whsec_new", body, header, T0)).toBe(true);
    expect(verify("whsec_old", body, header, new Date(T0.getTime() + 299_000))).toBe(true);
    expect(verify("whsec_new", body, header, new Date(T0.getTime() + 301_000))).toBe(false);
    expect(verify("whsec_other", body, header, T0)).toBe(false);
    expect(verify("whsec_new", body + " ", header, T0)).toBe(false);
  });

  it("backs off from 1 minute to 12 hours", () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(backoffMs)).toEqual([
      60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 43_200_000, 43_200_000,
    ]);
  });

  it("refuses private, loopback and link-local receivers outside local", () => {
    for (const ip of [
      "10.1.2.3",
      "127.0.0.1",
      "169.254.169.254",
      "192.168.1.1",
      "::1",
      "fd00::1",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("2001:4860:4860::8888")).toBe(true);
    const strict = { allowLocal: false };
    expect(() => checkUrlShape("http://example.com/hook", strict)).toThrow(/https/);
    expect(() => checkUrlShape("https://169.254.169.254/latest", strict)).toThrow(/public/);
    expect(() => checkUrlShape("https://u:p@example.com", strict)).toThrow(/credentials/);
    expect(checkUrlShape("https://example.com/hook", strict).host).toBe("example.com");
  });

  it("judges an IPv4 address carried inside IPv6 as that IPv4 address", () => {
    for (const ip of [
      // IPv4-mapped, dotted and hex (the URL parser writes [::ffff:169.254.169.254] as hex).
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "::FFFF:A9FE:A9FE",
      "0:0:0:0:0:ffff:a9fe:a9fe",
      "::ffff:10.0.0.1",
      "::ffff:0:0",
      // IPv4-translated (::ffff:0:a.b.c.d).
      "::ffff:0:127.0.0.1",
      "::ffff:0:a9fe:a9fe",
      // IPv4-compatible (deprecated): ::/96 is refused outright.
      "::127.0.0.1",
      "::7f00:1",
      "::8.8.8.8",
      // 6to4, NAT64 and Teredo carry an IPv4 address too: refused outright.
      "2002:7f00:1::",
      "2002:808:808::1",
      "64:ff9b::7f00:1",
      "64:ff9b::8.8.8.8",
      "64:ff9b:1::a9fe:a9fe",
      "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    // A public IPv4 address stays public in its mapped forms.
    expect(isPublicAddress("::ffff:8.8.8.8")).toBe(true);
    expect(isPublicAddress("::ffff:808:808")).toBe(true);

    const strict = { allowLocal: false };
    for (const raw of [
      "https://[::ffff:169.254.169.254]/latest",
      "https://[::ffff:127.0.0.1]/x",
      "https://[::ffff:0:127.0.0.1]/x",
      "https://[::127.0.0.1]/x",
      "https://[2002:a9fe:a9fe::]/x",
      "https://[64:ff9b::169.254.169.254]/x",
    ]) {
      expect(() => checkUrlShape(raw, strict), raw).toThrow(/public/);
    }
  });

  it("will not send to a name that resolves to a mapped private address", async () => {
    const r = await send(
      "https://hooks.example.com/x",
      "{}",
      "t=1",
      { allowLocal: false },
      async () => ["::ffff:a9fe:a9fe"],
    );
    expect(r.error).toBe("hooks.example.com resolves to a private address.");
  });

  it("will not send to a name that resolves to a private address", async () => {
    const r = await send(
      "https://hooks.example.com/x",
      "{}",
      "t=1",
      { allowLocal: false },
      async () => ["10.0.0.5"],
    );
    expect(r).toEqual({
      ok: false,
      status: null,
      error: "hooks.example.com resolves to a private address.",
    });
  });

  it("delivers to a local receiver with the signature header, and reports failures", async () => {
    const got: Array<{ sig: string | undefined; body: string }> = [];
    let status = 500;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        got.push({ sig: req.headers["weaveos-signature"] as string | undefined, body });
        res.statusCode = status;
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const target = `http://127.0.0.1:${port}/hook`;
    const local = { allowLocal: true };
    expect(await send(target, '{"a":1}', "t=1,v1=x", local)).toEqual({
      ok: false,
      status: 500,
      error: null,
    });
    status = 204;
    expect((await send(target, '{"a":1}', "t=1,v1=x", local)).ok).toBe(true);
    expect(got[1]).toEqual({ sig: "t=1,v1=x", body: '{"a":1}' });
    server.close();
  });

  it("gives up on a slow-drip receiver at the deadline, and stops reading a huge answer", async () => {
    const drips: NodeJS.Timeout[] = [];
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/drip") {
        // Never idle long enough for a socket timeout, never finished.
        res.writeHead(200);
        drips.push(setInterval(() => res.write("."), 50));
      } else {
        // An endless answer: the status is enough, the body is not read past the cap.
        res.writeHead(202);
        const chunk = Buffer.alloc(16 * 1024, 120);
        const pump = () => {
          while (res.write(chunk));
        };
        res.on("drain", pump);
        pump();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const local = { allowLocal: true };
    const started = Date.now();
    expect(await send(`${base}/drip`, "{}", "t=1,v1=x", local, undefined, 300)).toEqual({
      ok: false,
      status: null,
      error: "no answer in 0.3 s",
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await send(`${base}/flood`, "{}", "t=1,v1=x", local, undefined, 5_000)).toEqual({
      ok: true,
      status: 202,
      error: null,
    });
    drips.forEach(clearInterval);
    server.closeAllConnections();
    server.close();
  });
});

describe("idempotency request hashing", () => {
  it("ignores key order and undefined fields, not values", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: undefined } })).toBe(
      '{"a":{"d":[1,{"x":1,"y":2}]},"b":1}',
    );
    expect(requestHash("post", "/v1/locks", { a: 1, b: 2 })).toBe(
      requestHash("POST", "/v1/locks", { b: 2, a: 1 }),
    );
    expect(requestHash("POST", "/v1/locks", { a: 1 })).not.toBe(
      requestHash("POST", "/v1/locks", { a: 2 }),
    );
  });
});

describe.skipIf(!url)("with Postgres", { timeout: 30_000 }, () => {
  const db: PrismaClient = createDb(url ?? "");
  afterAll(() => db.$disconnect());
  const ROLLBACK = new Error("rollback");
  async function inTx(fn: (tx: Db) => Promise<void>) {
    await expect(
      db.$transaction(
        async (tx) => {
          await fn(tx);
          throw ROLLBACK;
        },
        { timeout: 25_000, maxWait: 10_000 },
      ),
    ).rejects.toBe(ROLLBACK);
  }
  const org = (tx: Db, mode = "test") =>
    tx.organisation.create({
      data: { name: "Acme", mode, partnerId: `0x${randomToken(16)}` },
    });

  it("authenticates an API key in its own mode only, and not once revoked", async () => {
    await inTx(async (tx) => {
      const o = await org(tx);
      const k = newApiKey("test");
      const row = await tx.apiKey.create({
        data: {
          organisationId: o.id,
          name: "ci",
          prefix: k.prefix,
          hash: k.hash,
          mode: "test",
          scopes: ["read", "quote"],
        },
      });
      const auth = new Auth({ db: tx, env: "sandbox", now: () => T0 });
      const p = await auth.apiKey(k.secret);
      expect(p).toMatchObject({ organisationId: o.id, mode: "test", onBehalfOf: false });
      expect([...p.scopes]).toEqual(["read", "quote"]);
      expect(() => requireScope(p, "lock")).toThrow(/lock scope/);
      expect((await tx.apiKey.findUniqueOrThrow({ where: { id: row.id } })).lastUsedAt).toEqual(T0);

      const prod = new Auth({ db: tx, env: "production", now: () => T0 });
      await expect(prod.apiKey(k.secret)).rejects.toThrow(/takes sk_live_ keys/);
      await tx.apiKey.update({ where: { id: row.id }, data: { revokedAt: T0 } });
      await expect(auth.apiKey(k.secret)).rejects.toBeInstanceOf(AuthError);
      await expect(auth.apiKey("sk_test_" + "x".repeat(40))).rejects.toThrow(/not valid/);
    });
  });

  it("authenticates a customer token for its customer and origin only, until it expires", async () => {
    await inTx(async (tx) => {
      const o = await org(tx);
      const t = newCustomerToken("test");
      expect(t.secret).toMatch(/^ct_test_[A-Za-z0-9]{40}$/);
      const customerId = "6f1d4c62-31f6-4d55-9f50-2a1f3b9a1c01";
      await tx.customerToken.create({
        data: {
          organisationId: o.id,
          mode: "test",
          customerId,
          hash: t.hash,
          origin: "https://app.example.com",
          createdBy: "6f1d4c62-31f6-4d55-9f50-2a1f3b9a1c02",
          expiresAt: new Date(T0.getTime() + 900_000),
        },
      });
      const auth = new Auth({ db: tx, env: "sandbox", now: () => T0 });
      const p = await auth.customerToken(t.secret, "https://app.example.com");
      expect(p).toMatchObject({ organisationId: o.id, mode: "test", customerId });
      expect([...p.scopes].sort()).toEqual(["lock", "quote", "read"]);
      expect(p.actor.kind).toBe("customer_token");

      await expect(auth.customerToken(t.secret, "https://evil.example")).rejects.toThrow(/origin/);
      await expect(auth.customerToken(t.secret, undefined)).rejects.toThrow(/origin/);
      const later = new Auth({
        db: tx,
        env: "sandbox",
        now: () => new Date(T0.getTime() + 900_000),
      });
      await expect(later.customerToken(t.secret, "https://app.example.com")).rejects.toThrow(
        /expired/,
      );
      const prod = new Auth({ db: tx, env: "production", now: () => T0 });
      await expect(prod.customerToken(t.secret, "https://app.example.com")).rejects.toThrow(
        /ct_live_/,
      );
      await expect(
        auth.customerToken("ct_test_" + "x".repeat(40), "https://app.example.com"),
      ).rejects.toBeInstanceOf(AuthError);
    });
  });

  it("matches a customer token's origin in any spelling, and refuses it once its key is revoked", async () => {
    await inTx(async (tx) => {
      const o = await org(tx);
      const k = newApiKey("test");
      const key = await tx.apiKey.create({
        data: {
          organisationId: o.id,
          name: "server",
          prefix: k.prefix,
          hash: k.hash,
          mode: "test",
          scopes: ["lock"],
        },
      });
      const t = newCustomerToken("test");
      await tx.customerToken.create({
        data: {
          organisationId: o.id,
          mode: "test",
          customerId: "6f1d4c62-31f6-4d55-9f50-2a1f3b9a1c01",
          hash: t.hash,
          // As stored before origins were normalised at creation.
          origin: "https://App.Example.com:443/",
          createdBy: key.id,
          expiresAt: new Date(T0.getTime() + 900_000),
        },
      });
      const auth = new Auth({ db: tx, env: "sandbox", now: () => T0 });
      expect(normaliseOrigin("HTTPS://App.Example.com:443/x?y")).toBe("https://app.example.com");
      expect(normaliseOrigin("app.example.com")).toBeNull();
      expect(normaliseOrigin("null")).toBeNull();
      await expect(auth.customerToken(t.secret, "https://app.example.com")).resolves.toMatchObject({
        organisationId: o.id,
      });
      await expect(auth.customerToken(t.secret, "https://app.example.com:8443")).rejects.toThrow(
        /origin/,
      );
      await expect(auth.customerToken(t.secret, "null")).rejects.toThrow(/origin/);
      await tx.apiKey.update({ where: { id: key.id }, data: { revokedAt: T0 } });
      await expect(auth.customerToken(t.secret, "https://app.example.com")).rejects.toThrow(
        /not valid/,
      );
    });
  });

  it("signs in once per link, then scopes by role; admins act on behalf, audited", async () => {
    await inTx(async (tx) => {
      let now = T0;
      const auth = new Auth({ db: tx, env: "local", now: () => now });
      const token = (await auth.magicLink("Ana@Example.com "))!;
      const { sessionToken, user } = await auth.signIn(token);
      expect(user.email).toBe("ana@example.com");
      await expect(auth.signIn(token)).rejects.toThrow(/used or expired/);
      const me = await auth.session(sessionToken);
      expect(me.id).toBe(user.id);

      const o = await org(tx);
      await tx.member.create({
        data: { organisationId: o.id, userId: user.id, role: "developer" },
      });
      const p = await auth.member(me, { organisation: o.id });
      expect([...p.scopes].sort()).toEqual(["lock", "quote", "read"]);
      await expect(auth.member(me, { onBehalfOf: o.id })).rejects.toThrow(/platform admins/);
      await tx.appUser.update({ where: { id: user.id }, data: { platformAdmin: true } });
      const admin = await auth.member(await auth.session(sessionToken), { onBehalfOf: o.id });
      expect(admin.onBehalfOf).toBe(true);
      expect(admin.scopes.has("admin")).toBe(true);

      now = new Date(T0.getTime() + 13 * 3_600_000); // idle over 12 hours
      await expect(auth.session(sessionToken)).rejects.toThrow(/expired/);
    });
  });

  it("limits sign-in links to 5 per address per 15 minutes", async () => {
    await inTx(async (tx) => {
      const auth = new Auth({ db: tx, env: "local", now: () => T0 });
      const tokens = [];
      for (let i = 0; i < 6; i++) tokens.push(await auth.magicLink("bo@example.com"));
      expect(tokens.filter((t) => t === null)).toHaveLength(1);
    });
  });

  it("queues one delivery per endpoint that wants the event", async () => {
    await inTx(async (tx) => {
      const o = await org(tx);
      const ep = (events: string[], enabled = true) =>
        tx.webhookEndpoint.create({
          data: {
            organisationId: o.id,
            mode: "test",
            url: "https://example.com",
            events,
            secretCipher: "x",
            enabled,
          },
        });
      const a = await ep(["lock.created", "lock.settled"]);
      await ep(["lock.settled"]);
      await ep(["lock.created"], false);
      const id = await emit(
        tx,
        { organisationId: o.id, mode: "test", type: "lock.created", data: { id: "l1" } },
        T0,
      );
      const deliveries = await tx.webhookDelivery.findMany({ where: { eventId: id } });
      expect(deliveries.map((d) => d.endpointId)).toEqual([a.id]);
      await expect(
        tx.$executeRawUnsafe(`UPDATE event SET type = 'x' WHERE id = '${id}'`),
      ).rejects.toThrow(/append-only|permission denied/);
    });
  });

  it("lets only one of many concurrent requests with a key run, then replays it", async () => {
    const scope = `test:${randomToken(12)}`;
    const idem = new Idempotency(db, () => T0);
    const hash = requestHash("POST", "/v1/locks", { quoteId: "q1" });
    try {
      const claims = await Promise.all(
        Array.from({ length: 8 }, () => idem.claim(scope, "k1", hash)),
      );
      expect(claims.filter((c) => c.kind === "new")).toHaveLength(1);
      expect(claims.filter((c) => c.kind === "in_use")).toHaveLength(7);
      await idem.finish(scope, "k1", 201, { id: "lock-1" });
      expect(await idem.claim(scope, "k1", hash)).toEqual({
        kind: "replay",
        status: 201,
        body: { id: "lock-1" },
      });
      const other = requestHash("POST", "/v1/locks", { quoteId: "q2" });
      expect(await idem.claim(scope, "k1", other)).toEqual({ kind: "reused" });

      // A failed request is released so the client can retry with the same key.
      expect(await idem.claim(scope, "k2", hash)).toEqual({ kind: "new" });
      await idem.release(scope, "k2");
      expect(await idem.claim(scope, "k2", hash)).toEqual({ kind: "new" });

      // After 24 hours the key is free again, and the sweep deletes it.
      const later = new Idempotency(db, () => new Date(T0.getTime() + 24 * 3_600_000 + 1));
      expect(await later.claim(scope, "k1", other)).toEqual({ kind: "new" });
    } finally {
      await db.idempotencyKey.deleteMany({ where: { scope } });
    }
  });
});

describe("request limits", () => {
  it("bursts to 200, then allows 100 a second", async () => {
    const l = new MemoryRequestLimiter();
    let ok = 0;
    for (let i = 0; i < 250; i++) if ((await l.take("k", 0)).ok) ok++;
    expect(ok).toBe(200);
    expect(await l.take("k", 0)).toEqual({ ok: false, retryAfterSeconds: 1 });
    let later = 0;
    for (let i = 0; i < 150; i++) if ((await l.take("k", 1_000)).ok) later++;
    expect(later).toBe(100);
    expect((await l.take("other", 1_000)).ok).toBe(true);
  });

  it("counts an IPv6 client by its /64, and an IPv4-mapped address as the IPv4", () => {
    expect(addressKey("203.0.113.7")).toBe("203.0.113.7");
    expect(addressKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(addressKey("2001:DB8:1:2:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2::/64");
    expect(addressKey("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    expect(addressKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(addressKey("::ffff:cb00:7107")).toBe("203.0.113.7");
    expect(addressKey("::1")).toBe("0:0:0:0::/64");
    expect(addressKey("not an address")).toBe("not an address");
  });
});

describe("safeError", () => {
  it("keeps viem's short message and drops the RPC URL a provider key may sit in", () => {
    const viemLike = Object.assign(
      new Error(
        "HTTP request failed.\n\nURL: https://arc-testnet.example.com/v2/SECRETKEY123\nRequest body: {}",
      ),
      { name: "HttpRequestError", shortMessage: "HTTP request failed.", code: -32603 },
    );
    expect(safeError(viemLike)).toEqual({
      message: "HTTP request failed.",
      name: "HttpRequestError",
      code: "-32603",
    });
  });

  it("strips every URL from a plain message, database URLs included", () => {
    const e = Object.assign(
      new Error(
        "connect to https://rpc.example.com/key/abc?x=1 and postgresql://app:hunter2@db:5432/certa failed",
      ),
      { code: "ECONNREFUSED" },
    );
    const s = safeError(e);
    expect(s).toEqual({
      message: "connect to <url> and <url> failed",
      name: "Error",
      code: "ECONNREFUSED",
    });
    expect(JSON.stringify(safeError({ shortMessage: "see http://x.test/SECRET" }))).not.toContain(
      "SECRET",
    );
  });

  it("copes with things that are not errors", () => {
    expect(safeError("boom at https://x.test/k")).toEqual({ message: "boom at <url>" });
    expect(safeError(undefined)).toEqual({ message: "undefined" });
    expect(safeError(null)).toEqual({ message: "null" });
  });
});
