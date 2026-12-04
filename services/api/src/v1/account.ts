/**
 * Account routes for WeaveOS's own apps (decision P4): Google sign-in (magic links are kept but
 * have no email sender), the session, the signed-in user, organisations and API keys. API keys
 * cannot reach these: a leaked key can never mint another key.
 */
import { randomBytes } from "node:crypto";
import type { EmailSender } from "@certa/adapters";
import { productName } from "@certa/config";
import {
  Auth,
  GoogleUnavailableError,
  audit,
  modeOf,
  newApiKey,
  type Db,
  type GoogleIdTokens,
  type Role,
  type Scope,
  type SessionUser,
} from "@certa/platform";
import { ApiError, notFound } from "./errors.js";
import { sessionCookie, type V1Router } from "./router.js";

export interface AccountDeps {
  env: string;
  email: EmailSender;
  /** Where the sign-in link points: `${appUrl}/sign-in?token=…`. */
  appUrl: string;
  secureCookies: boolean;
  /** Checks Google ID tokens. Null: GOOGLE_CLIENT_IDS is unset and Google sign-in answers 503. */
  google: GoogleIdTokens | null;
  /** Magic-link sign-in (CERTA_MAGIC_LINK=1). Off: both magic-link routes answer 503. */
  magicLink: boolean;
}

/**
 * Google sign-in replaced the magic link (2026-12-03). The routes stay for tests and a future
 * email sender, but a public route that writes rows and queues mail for any address is not
 * left open while nobody uses it.
 */
const magicLinkOff = () =>
  new ApiError(
    503,
    "UNAVAILABLE",
    "Magic-link sign-in is switched off here (CERTA_MAGIC_LINK). Sign in with Google: POST /v1/auth/google.",
  );

type OrgRow = { id: string; name: string; mode: string; createdAt: Date };

const orgView = (o: OrgRow, role: Role) => ({
  id: o.id,
  name: o.name,
  mode: o.mode,
  role,
  createdAt: o.createdAt.toISOString(),
});

type KeyRow = {
  id: string;
  name: string;
  prefix: string;
  mode: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
};

export const apiKeyView = (k: KeyRow) => ({
  id: k.id,
  name: k.name,
  prefix: k.prefix,
  mode: k.mode,
  scopes: k.scopes,
  createdAt: k.createdAt.toISOString(),
  lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
  revokedAt: k.revokedAt?.toISOString() ?? null,
});

async function me(db: Db, user: SessionUser, env: string) {
  const members = await db.member.findMany({ where: { userId: user.id } });
  const orgs = await db.organisation.findMany({
    where: { id: { in: members.map((m) => m.organisationId) }, mode: modeOf(env) },
    orderBy: { createdAt: "asc" },
  });
  const roleOf = new Map(members.map((m) => [m.organisationId, m.role as Role]));
  return {
    id: user.id,
    email: user.email,
    platformAdmin: user.platformAdmin,
    organisations: orgs.map((o) => orgView(o, roleOf.get(o.id)!)),
  };
}

/** FeeRouter partner id: 32 random bytes as hex (bytes32 on-chain). */
const newPartnerId = () => `0x${randomBytes(32).toString("hex")}`;

export function registerAccount(r: V1Router, d: AccountDeps): void {
  r.op<{ email: string }>("requestMagicLink", { kind: "public" }, async (c) => {
    if (!d.magicLink) throw magicLinkOff();
    const auth = new Auth({ db: c.db, env: d.env, now: () => c.now });
    const token = await auth.magicLink(c.body.email);
    // Same answer either way, so the reply never says whether an address is known or capped.
    if (token) {
      const link = `${d.appUrl}/sign-in?token=${encodeURIComponent(token)}`;
      await d.email.send({
        to: c.body.email.trim().toLowerCase(),
        subject: `Your ${productName()} sign-in link`,
        text: `Sign in to ${productName()}: ${link}\n\nThe link works once, for 15 minutes. If you did not ask for it, ignore this email.`,
      });
    }
    return { status: 202, body: { sent: true } };
  });

  r.op<{ token: string }>("createSession", { kind: "public" }, async (c) => {
    if (!d.magicLink) throw magicLinkOff();
    const auth = new Auth({ db: c.db, env: d.env, now: () => c.now });
    const { sessionToken, user } = await auth.signIn(c.body.token);
    await audit(c.db, { actor: `user:${user.email}` }, "session.created", `user:${user.id}`);
    return {
      status: 201,
      body: await me(c.db, user, d.env),
      headers: { "Set-Cookie": sessionCookie(sessionToken, d.secureCookies) },
    };
  });

  // Public, so the router limits it per address, like the magic link. Google's keys are cached,
  // so the check inside the transaction rarely waits on the network (jose gives up after 5 s).
  // A replay returns the user without the cookie (headers are never stored), so a replayed
  // request never hands out the session again.
  r.op<{ idToken: string }>("createGoogleSession", { kind: "public" }, async (c) => {
    if (!d.google) {
      throw new ApiError(
        503,
        "UNAVAILABLE",
        "Google sign-in is not configured here: set GOOGLE_CLIENT_IDS on the API.",
      );
    }
    let email: string;
    try {
      ({ email } = await d.google.verify(c.body.idToken, c.now));
    } catch (e) {
      if (e instanceof GoogleUnavailableError) {
        c.req.log.warn({ error: e.message }, "Google keys unavailable");
        throw new ApiError(
          503,
          "UNAVAILABLE",
          "Could not reach Google to check the sign-in. Retry shortly.",
        );
      }
      throw e;
    }
    const auth = new Auth({ db: c.db, env: d.env, now: () => c.now });
    const { sessionToken, user } = await auth.signInVerified(email);
    await audit(c.db, { actor: `user:${user.email}` }, "session.created", `user:${user.id}`, {
      after: { method: "google" },
    });
    return {
      status: 201,
      body: await me(c.db, user, d.env),
      headers: { "Set-Cookie": sessionCookie(sessionToken, d.secureCookies) },
    };
  });

  r.op("deleteSession", { kind: "user" }, async (c) => {
    await new Auth({ db: c.db, env: d.env, now: () => c.now }).signOut(c.user!.sessionId);
    return {
      status: 200,
      body: { signedOut: true },
      headers: { "Set-Cookie": sessionCookie("", d.secureCookies, 0) },
    };
  });

  r.op("getMe", { kind: "user" }, async (c) => ({
    status: 200,
    body: await me(c.db, c.user!, d.env),
  }));

  r.op<{ name: string }>("createOrganisation", { kind: "user" }, async (c) => {
    const org = await c.db.organisation.create({
      data: { name: c.body.name.trim(), mode: modeOf(d.env), partnerId: newPartnerId() },
    });
    await c.db.member.create({
      data: { organisationId: org.id, userId: c.user!.id, role: "owner" },
    });
    await audit(
      c.db,
      { actor: `user:${c.user!.email}` },
      "organisation.created",
      `organisation:${org.id}`,
      {
        after: { name: org.name, mode: org.mode },
      },
    );
    return { status: 201, body: orgView(org, "owner") };
  });

  r.op<{ name: string; scopes: Scope[] }>(
    "createApiKey",
    { kind: "member", scope: "admin" },
    async (c) => {
      const p = c.principal;
      const key = newApiKey(p.mode);
      const row = await c.db.apiKey.create({
        data: {
          organisationId: p.organisationId,
          name: c.body.name.trim(),
          prefix: key.prefix,
          hash: key.hash,
          mode: p.mode,
          scopes: c.body.scopes,
          createdBy: c.user!.id,
        },
      });
      await audit(c.db, p, "api_key.created", `api_key:${row.id}`, {
        after: { name: row.name, scopes: row.scopes, prefix: row.prefix },
      });
      // The secret leaves once, here; the stored idempotent replay never holds it.
      return {
        status: 201,
        body: { ...apiKeyView(row), secret: key.secret },
        replayBody: apiKeyView(row),
      };
    },
  );

  r.op("listApiKeys", { kind: "member", scope: "read" }, async (c) => {
    const rows = await c.db.apiKey.findMany({
      where: { organisationId: c.principal.organisationId, mode: c.principal.mode },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return { status: 200, body: { data: rows.map(apiKeyView) } };
  });

  r.op<unknown, { id: string }>("revokeApiKey", { kind: "member", scope: "admin" }, async (c) => {
    const p = c.principal;
    const key = await c.db.apiKey.findFirst({
      where: { id: c.params.id, organisationId: p.organisationId, mode: p.mode },
    });
    if (!key) throw notFound("API key");
    if (key.revokedAt) return { status: 200, body: apiKeyView(key) };
    const row = await c.db.apiKey.update({
      where: { id: key.id },
      data: { revokedAt: c.now },
    });
    await audit(c.db, p, "api_key.revoked", `api_key:${row.id}`);
    return { status: 200, body: apiKeyView(row) };
  });
}
