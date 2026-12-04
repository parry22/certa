import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { loadConfig } from "@certa/config";
import { createAdapters, type EmailMessage } from "@certa/adapters";
import { createDb, type PrismaClient } from "@certa/db";
import { specValidator } from "@certa/api-spec";
import {
  LOCAL_ENCRYPTION_KEY,
  MemoryRequestLimiter,
  SecretBox,
  type RequestLimiter,
} from "@certa/platform";
import { buildApi } from "../app.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;
const spec = specValidator();

/** Check every response against the spec, as the contract tests will. */
function conforms(opId: string, res: LightMyRequestResponse) {
  const body = res.body === "" ? undefined : res.json();
  expect(spec.response(opId, res.statusCode, body), `${opId} ${res.statusCode}`).toEqual([]);
  return body;
}

describe.skipIf(!url)("/v1 account routes", { timeout: 30_000 }, () => {
  let db: PrismaClient;
  let app: FastifyInstance;
  const sent: EmailMessage[] = [];
  let limiter: RequestLimiter = new MemoryRequestLimiter();
  const email = `dev+${randomUUID()}@example.com`;

  beforeAll(() => {
    const config = loadConfig(
      { ...process.env, CERTA_ENV: "local" },
      { localDeploymentsFile: null },
    );
    db = createDb(url!);
    app = buildApi({
      config,
      adapters: {
        ...createAdapters(config),
        email: { send: async (m) => (sent.push(m), { id: String(sent.length) }) },
      },
      checks: {},
      v1: {
        db,
        // Swappable, to test 429.
        limiter: { take: (k, n) => limiter.take(k, n) },
        docsBase: "https://docs.test",
        appUrl: "http://app.test",
        quoting: null,
        secretBox: new SecretBox(LOCAL_ENCRYPTION_KEY),
        chain: null,
        // These tests sign in by magic link, switched off by default (CERTA_MAGIC_LINK).
        magicLink: true,
      },
    });
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: path,
      payload: body as object,
      headers: { "idempotency-key": randomUUID(), ...headers },
    });

  async function signIn(): Promise<string> {
    const res = await post("/v1/auth/magic-link", { email });
    expect(conforms("requestMagicLink", res)).toEqual({ sent: true });
    expect(res.statusCode).toBe(202);
    const token = /token=([A-Za-z0-9]+)/.exec(sent.at(-1)!.text)![1]!;
    const s = await post("/v1/auth/session", { token });
    expect(s.statusCode).toBe(201);
    conforms("createSession", s);
    const cookie = String(s.headers["set-cookie"]);
    expect(cookie).toMatch(/^weaveos_session=[A-Za-z0-9]+; Path=\/; HttpOnly; SameSite=Lax/);
    expect(cookie).not.toContain("Secure"); // local http only
    // The link works once.
    const again = await post("/v1/auth/session", { token });
    expect(again.statusCode).toBe(401);
    expect(conforms("createSession", again).code).toBe("UNAUTHORIZED");
    return cookie.split(";")[0]!;
  }

  it("signs in by magic link, makes an organisation and a key, and replays safely", async () => {
    const cookie = await signIn();
    const me = await app.inject({ method: "GET", url: "/v1/me", headers: { cookie } });
    expect(conforms("getMe", me)).toMatchObject({ email, organisations: [] });
    expect(me.headers["request-id"]).toMatch(/^req_[0-9a-f]{32}$/);

    const orgKey = randomUUID();
    const org = await post(
      "/v1/organisations",
      { name: "Acme Pay" },
      { cookie, "idempotency-key": orgKey },
    );
    expect(org.statusCode).toBe(201);
    const o = conforms("createOrganisation", org);
    expect(o).toMatchObject({ name: "Acme Pay", mode: "test", role: "owner" });

    // Same key, same body: the same organisation, not a second one.
    const replay = await post(
      "/v1/organisations",
      { name: "Acme Pay" },
      { cookie, "idempotency-key": orgKey },
    );
    expect(replay.statusCode).toBe(201);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.json().id).toBe(o.id);
    // Same key, other body: refused.
    const reused = await post(
      "/v1/organisations",
      { name: "Other" },
      { cookie, "idempotency-key": orgKey },
    );
    expect(reused.statusCode).toBe(422);
    expect(conforms("createOrganisation", reused)).toMatchObject({
      code: "IDEMPOTENCY_KEY_REUSED",
      field: "Idempotency-Key",
      docsUrl: "https://docs.test/errors#idempotency_key_reused",
    });
    const mine = (await app.inject({ method: "GET", url: "/v1/me", headers: { cookie } })).json();
    expect(mine.organisations).toHaveLength(1);

    const inOrg = { cookie, "weaveos-organisation": o.id };
    const keyIdem = randomUUID();
    const created = await post(
      "/v1/api-keys",
      { name: "server", scopes: ["read", "quote", "lock"] },
      { ...inOrg, "idempotency-key": keyIdem },
    );
    expect(created.statusCode).toBe(201);
    const k = conforms("createApiKey", created);
    expect(k.secret).toMatch(/^sk_test_[A-Za-z0-9]{40}$/);
    expect(k.prefix).toBe(k.secret.slice(0, 12));

    // A replay never returns the secret: it was never stored.
    const kReplay = await post(
      "/v1/api-keys",
      { name: "server", scopes: ["read", "quote", "lock"] },
      { ...inOrg, "idempotency-key": keyIdem },
    );
    expect(kReplay.statusCode).toBe(201);
    expect(conforms("createApiKey", kReplay)).toMatchObject({ id: k.id });
    expect(kReplay.json().secret).toBeUndefined();
    const stored = await db.idempotencyKey.findMany({ where: { key: keyIdem } });
    expect(JSON.stringify(stored)).not.toContain(k.secret);
    expect(await db.apiKey.count({ where: { organisationId: o.id } })).toBe(1);

    const list = await app.inject({ method: "GET", url: "/v1/api-keys", headers: inOrg });
    expect(conforms("listApiKeys", list).data.map((x: { id: string }) => x.id)).toEqual([k.id]);
    expect(list.body).not.toContain(k.secret);

    // Clients built before the WeaveOS rename send certa_session and Certa-Organisation.
    const legacy = await app.inject({
      method: "GET",
      url: "/v1/api-keys",
      headers: {
        cookie: cookie.replace(/^weaveos_session=/, "certa_session="),
        "certa-organisation": o.id,
      },
    });
    expect(legacy.statusCode, legacy.body).toBe(200);
    expect(legacy.json().data.map((x: { id: string }) => x.id)).toEqual([k.id]);

    // An API key cannot reach account routes (session only), so it cannot mint keys.
    const byKey = await post(
      "/v1/api-keys",
      { name: "x", scopes: ["admin"] },
      { authorization: `Bearer ${k.secret}`, "weaveos-organisation": o.id },
    );
    expect(byKey.statusCode).toBe(401);
    conforms("createApiKey", byKey);

    // Not a member: forbidden, and no hint whether the organisation exists.
    const other = await post(
      "/v1/api-keys",
      { name: "x", scopes: ["read"] },
      { cookie, "weaveos-organisation": randomUUID() },
    );
    expect(other.statusCode).toBe(403);
    conforms("createApiKey", other);

    const revoked = await app.inject({
      method: "DELETE",
      url: `/v1/api-keys/${k.id}`,
      headers: inOrg,
    });
    expect(revoked.statusCode).toBe(200);
    expect(conforms("revokeApiKey", revoked).revokedAt).not.toBeNull();
    const missing = await app.inject({
      method: "DELETE",
      url: `/v1/api-keys/${randomUUID()}`,
      headers: inOrg,
    });
    expect(missing.statusCode).toBe(404);
    conforms("revokeApiKey", missing);

    const audited = await db.auditLog.findMany({ where: { target: `api_key:${k.id}` } });
    expect(audited.map((a) => a.action).sort()).toEqual(["api_key.created", "api_key.revoked"]);
    expect(audited[0]!.actor).toBe(`user:${email}`);

    const out = await app.inject({
      method: "DELETE",
      url: "/v1/auth/session",
      headers: { cookie, "content-type": "application/json" },
      payload: "",
    });
    expect(conforms("deleteSession", out)).toEqual({ signedOut: true });
    expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");
    const after = await app.inject({ method: "GET", url: "/v1/me", headers: { cookie } });
    expect(after.statusCode).toBe(401);
    conforms("getMe", after);
  });

  it("runs a POST once when the same key arrives concurrently", async () => {
    const cookie = await signIn();
    const key = randomUUID();
    const name = `Race ${key}`;
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        post("/v1/organisations", { name }, { cookie, "idempotency-key": key }),
      ),
    );
    for (const r of results) conforms("createOrganisation", r);
    const ok = results.filter((r) => r.statusCode === 201);
    // Each is either the one creation, a replay of it, or told to retry (still running).
    expect(results.every((r) => r.statusCode === 201 || r.statusCode === 409)).toBe(true);
    expect(new Set(ok.map((r) => r.json().id)).size).toBe(1);
    expect(await db.organisation.count({ where: { name } })).toBe(1);
  });

  it("answers 202 for unknown and over-asked addresses alike", async () => {
    const stranger = `x+${randomUUID()}@example.com`;
    const before = sent.length;
    for (let i = 0; i < 7; i++) {
      const res = await post("/v1/auth/magic-link", { email: stranger });
      expect(res.statusCode).toBe(202);
    }
    expect(sent.length - before).toBe(5); // capped at 5 per 15 minutes, silently
  });

  it("refuses malformed requests in the error shape", async () => {
    const noKey = await app.inject({
      method: "POST",
      url: "/v1/auth/magic-link",
      payload: { email },
    });
    expect(noKey.statusCode).toBe(400);
    expect(conforms("requestMagicLink", noKey)).toMatchObject({
      code: "INVALID_REQUEST",
      field: "idempotency-key",
    });
    const bad = await post("/v1/auth/magic-link", { email: "nope", extra: 1 });
    expect(bad.statusCode).toBe(400);
    const b = conforms("requestMagicLink", bad);
    expect(b.detail.problems.map((p: { field: string }) => p.field).sort()).toEqual([
      "body.email",
      "body.extra",
    ]);
    const notJson = await app.inject({
      method: "POST",
      url: "/v1/auth/magic-link",
      headers: { "idempotency-key": randomUUID(), "content-type": "application/json" },
      payload: "{",
    });
    expect(notJson.statusCode).toBe(400);
    conforms("requestMagicLink", notJson);
    const none = await app.inject({ method: "GET", url: "/v1/nothing" });
    expect(none.statusCode).toBe(404);
    expect(none.json()).toMatchObject({ code: "NOT_FOUND", requestId: none.headers["request-id"] });
  });

  it("limits requests with 429 and Retry-After", async () => {
    limiter = new MemoryRequestLimiter({ ratePerSecond: 1, burst: 1 });
    try {
      const a = await post("/v1/auth/magic-link", { email: `y+${randomUUID()}@example.com` });
      expect(a.statusCode).toBe(202);
      const b = await post("/v1/auth/magic-link", { email: `y+${randomUUID()}@example.com` });
      expect(b.statusCode).toBe(429);
      expect(b.headers["retry-after"]).toBe("1");
      expect(conforms("requestMagicLink", b).code).toBe("RATE_LIMITED");
    } finally {
      limiter = new MemoryRequestLimiter();
    }
  });
});
