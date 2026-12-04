/**
 * POST /v1/auth/google: a Google ID token (signed by the harness's local key standing in for
 * Google's) becomes a session, the user is found or created by address, and the session works
 * for the account routes. No network: the harness's verifier has the public key locally.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { MemoryRequestLimiter } from "@certa/platform";
import { conforms, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("/v1 Google sign-in", { timeout: 30_000 }, () => {
  let h: Harness;
  let off: Harness;
  beforeAll(() => {
    h = harness({ quoting: false });
    off = harness({ quoting: false, google: false, magicLink: false });
  });
  afterAll(async () => {
    await h.close();
    await off.close();
  });

  it("signs in with a verified Google address, once per user, and the session works", async () => {
    const email = `Dev+${randomUUID()}@Example.com`;
    const res = await h.post("/v1/auth/google", { idToken: await h.googleIdToken({ email }) });
    expect(res.statusCode, res.body).toBe(201);
    const me = conforms("createGoogleSession", res);
    expect(me).toMatchObject({ email: email.toLowerCase(), organisations: [] });
    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toMatch(/^weaveos_session=[A-Za-z0-9]+; Path=\/; HttpOnly; SameSite=Lax/);
    const session = cookie.split(";")[0]!;

    const org = await h.post("/v1/organisations", { name: "Google Co" }, { cookie: session });
    expect(org.statusCode).toBe(201);
    const orgId = org.json().id as string;
    const keys = await h.get("/v1/api-keys", { cookie: session, "weaveos-organisation": orgId });
    expect(keys.statusCode).toBe(200);

    // The same address again (another case): the same user, with the organisation.
    const again = await h.post("/v1/auth/google", {
      idToken: await h.googleIdToken({ email: email.toUpperCase() }),
    });
    expect(again.statusCode).toBe(201);
    expect(again.json()).toMatchObject({ id: me.id, organisations: [{ id: orgId }] });
    expect(await h.db.appUser.count({ where: { email: email.toLowerCase() } })).toBe(1);

    const audited = await h.db.auditLog.findMany({
      where: { target: `user:${me.id as string}`, action: "session.created" },
    });
    expect(audited).toHaveLength(2);
    expect(audited[0]).toMatchObject({ actor: `user:${email.toLowerCase()}` });
    expect(audited[0]!.after).toEqual({ method: "google" });
  });

  it("never hands out the session again on an idempotent replay", async () => {
    const idToken = await h.googleIdToken();
    const key = randomUUID();
    const first = await h.post("/v1/auth/google", { idToken }, { "idempotency-key": key });
    expect(first.headers["set-cookie"]).toBeDefined();
    const replay = await h.post("/v1/auth/google", { idToken }, { "idempotency-key": key });
    expect(replay.statusCode).toBe(201);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.headers["set-cookie"]).toBeUndefined();
    expect(replay.json().id).toBe(first.json().id);
  });

  it("refuses tokens it cannot trust with 401, and creates nobody", async () => {
    const email = `nobody+${randomUUID()}@example.com`;
    const s = Math.floor(h.clock.now().getTime() / 1000);
    for (const claims of [
      { email, email_verified: false },
      { email, aud: "someone-else.apps.googleusercontent.com" },
      { email, iss: "https://evil.example" },
      { email, iat: s - 7_200, exp: s - 3_600 },
    ]) {
      const res = await h.post("/v1/auth/google", { idToken: await h.googleIdToken(claims) });
      expect(res.statusCode, JSON.stringify(claims)).toBe(401);
      expect(conforms("createGoogleSession", res).code).toBe("UNAUTHORIZED");
      expect(res.headers["set-cookie"]).toBeUndefined();
    }
    // A token whose signature does not match (payload swapped).
    const [head, , sig] = (await h.googleIdToken({ email })).split(".");
    const forged = Buffer.from(
      JSON.stringify({ iss: "https://accounts.google.com", email, email_verified: true }),
    ).toString("base64url");
    const res = await h.post("/v1/auth/google", { idToken: `${head}.${forged}.${sig}` });
    expect(res.statusCode).toBe(401);
    expect(await h.db.appUser.count({ where: { email } })).toBe(0);

    const malformed = await h.post("/v1/auth/google", { idToken: "not a token at all" });
    expect(malformed.statusCode).toBe(400);
    expect(conforms("createGoogleSession", malformed).field).toBe("idToken");
  });

  it("answers 503 UNAVAILABLE when Google sign-in is not configured", async () => {
    const res = await off.post("/v1/auth/google", { idToken: await h.googleIdToken() });
    expect(res.statusCode).toBe(503);
    expect(conforms("createGoogleSession", res).code).toBe("UNAVAILABLE");
  });

  it("answers 503 UNAVAILABLE for the magic-link routes unless CERTA_MAGIC_LINK is on", async () => {
    const before = off.sent.length;
    const email = `nobody+${randomUUID()}@example.com`;
    const link = await off.post("/v1/auth/magic-link", { email });
    expect(link.statusCode).toBe(503);
    expect(conforms("requestMagicLink", link).code).toBe("UNAVAILABLE");
    const session = await off.post("/v1/auth/session", { token: "x".repeat(43) });
    expect(session.statusCode).toBe(503);
    expect(conforms("createSession", session).code).toBe("UNAVAILABLE");
    // Nothing queued, nothing stored.
    expect(off.sent.length).toBe(before);
    expect(await off.db.magicLink.count({ where: { email } })).toBe(0);
  });

  it("is rate limited per address, like the magic link", async () => {
    h.setLimiter(new MemoryRequestLimiter({ ratePerSecond: 1, burst: 1 }));
    try {
      const a = await h.post("/v1/auth/google", { idToken: await h.googleIdToken() });
      expect(a.statusCode).toBe(201);
      const b = await h.post("/v1/auth/google", { idToken: await h.googleIdToken() });
      expect(b.statusCode).toBe(429);
      expect(conforms("createGoogleSession", b).code).toBe("RATE_LIMITED");
    } finally {
      h.setLimiter(new MemoryRequestLimiter());
    }
  });
});
