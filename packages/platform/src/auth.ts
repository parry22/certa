/**
 * Who is calling (decisions P2 and P4). Partners call with API keys; WeaveOS's own apps call with
 * a session from Google sign-in (google.ts; the magic link is kept but has no sender). Both
 * end as a Principal: an organisation, its mode, the scopes granted and the actor to put in
 * the audit log.
 */
import type { Prisma, PrismaClient } from "@certa/db";
import {
  customerTokenMode,
  keyMode,
  modeOf,
  scopesOfRole,
  type Mode,
  type Role,
  type Scope,
} from "./keys.js";
import { randomToken, sha256 } from "./secrets.js";

export type Db = PrismaClient | Prisma.TransactionClient;

export type Actor =
  | { kind: "api_key"; id: string }
  | { kind: "user"; id: string; email: string }
  /** The Lock button widget in a customer's browser (Phase 5, X9). */
  | { kind: "customer_token"; id: string }
  /** A hedge rule firing on schedule (the keeper), acting for its organisation. */
  | { kind: "hedge_rule"; id: string };

export interface Principal {
  organisationId: string;
  mode: Mode;
  scopes: ReadonlySet<Scope>;
  actor: Actor;
  /** A platform admin acting for this organisation (WeaveOS-On-Behalf-Of). Always audited. */
  onBehalfOf: boolean;
  /** Set for a customer token: everything the caller does is for this customer only. */
  customerId?: string;
}

export interface SessionUser {
  id: string;
  email: string;
  platformAdmin: boolean;
  sessionId: string;
}

export type AuthCode = "UNAUTHORIZED" | "FORBIDDEN";

export class AuthError extends Error {
  constructor(
    readonly code: AuthCode,
    message: string,
  ) {
    super(message);
  }
  get status() {
    return this.code === "UNAUTHORIZED" ? 401 : 403;
  }
}

/**
 * A web origin in its one canonical spelling (`new URL(x).origin`: lower-case scheme and host,
 * default port dropped, no path), or null when `raw` is not an http(s) URL.
 */
export function normaliseOrigin(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

export const SESSION_COOKIE = "weaveos_session";
const SESSION_TTL_MS = 7 * 24 * 3_600_000;
const SESSION_IDLE_MS = 12 * 3_600_000;
const MAGIC_LINK_TTL_MS = 15 * 60_000;
/** Links per address per 15 minutes. */
const MAGIC_LINKS_PER_WINDOW = 5;
/** lastUsedAt / lastSeenAt are written at most this often, to keep hot paths read-only. */
const TOUCH_EVERY_MS = 60_000;

export interface AuthDeps {
  db: Db;
  env: string;
  now: () => Date;
}

export class Auth {
  readonly mode: Mode;
  constructor(private readonly d: AuthDeps) {
    this.mode = modeOf(d.env);
  }

  /** A principal from an API key (`Authorization: Bearer sk_…`). */
  async apiKey(secret: string): Promise<Principal> {
    const mode = keyMode(secret);
    if (mode === null) throw new AuthError("UNAUTHORIZED", "That is not a WeaveOS API key.");
    if (mode !== this.mode) {
      throw new AuthError(
        "UNAUTHORIZED",
        `This environment takes sk_${this.mode}_ keys; that is an sk_${mode}_ key.`,
      );
    }
    const key = await this.d.db.apiKey.findUnique({ where: { hash: sha256(secret) } });
    if (!key || key.revokedAt !== null || key.mode !== mode) {
      throw new AuthError("UNAUTHORIZED", "That API key is not valid or was revoked.");
    }
    const now = this.d.now();
    if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
      await this.d.db.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: now } });
    }
    return {
      organisationId: key.organisationId,
      mode,
      scopes: new Set(key.scopes as Scope[]),
      actor: { kind: "api_key", id: key.id },
      onBehalfOf: false,
    };
  }

  /**
   * A principal from a customer token (`Authorization: Bearer ct_…`), sent by the Lock button
   * widget from `origin` (the request's Origin header). Quote, lock and read, for one customer.
   */
  async customerToken(secret: string, origin: string | undefined): Promise<Principal> {
    const mode = customerTokenMode(secret);
    if (mode === null) throw new AuthError("UNAUTHORIZED", "That is not a WeaveOS customer token.");
    if (mode !== this.mode) {
      throw new AuthError(
        "UNAUTHORIZED",
        `This environment takes ct_${this.mode}_ tokens; that is a ct_${mode}_ token.`,
      );
    }
    const t = await this.d.db.customerToken.findUnique({ where: { hash: sha256(secret) } });
    if (!t || t.mode !== mode) {
      throw new AuthError("UNAUTHORIZED", "That customer token is not valid.");
    }
    if (t.expiresAt <= this.d.now()) {
      throw new AuthError(
        "UNAUTHORIZED",
        "That customer token has expired. Ask your server for a new one.",
      );
    }
    // Both sides normalised: browsers send `https://app.example.com`, a partner may have
    // written `https://App.example.com:443/`; they are the same origin.
    const want = normaliseOrigin(t.origin) ?? t.origin;
    if (origin === undefined || normaliseOrigin(origin) !== want) {
      throw new AuthError(
        "UNAUTHORIZED",
        `That customer token works only from ${want}, not from this origin.`,
      );
    }
    // A token lives no longer than the API key that made it: revoking a leaked key also stops
    // the tokens it handed out. Tokens made in a signed-in session name a user, not a key, and
    // have no key to check.
    const maker = await this.d.db.apiKey.findUnique({
      where: { id: t.createdBy },
      select: { revokedAt: true },
    });
    if (maker && maker.revokedAt !== null) {
      throw new AuthError("UNAUTHORIZED", "That customer token is not valid.");
    }
    return {
      organisationId: t.organisationId,
      mode,
      scopes: new Set<Scope>(["read", "quote", "lock"]),
      actor: { kind: "customer_token", id: t.id },
      onBehalfOf: false,
      customerId: t.customerId,
    };
  }

  /** The user behind a session cookie. */
  async session(token: string): Promise<SessionUser> {
    const s = await this.d.db.appSession.findUnique({ where: { tokenHash: sha256(token) } });
    const now = this.d.now();
    if (
      !s ||
      s.revokedAt !== null ||
      s.expiresAt <= now ||
      now.getTime() - s.lastSeenAt.getTime() > SESSION_IDLE_MS
    ) {
      throw new AuthError("UNAUTHORIZED", "Sign in again: the session is missing or expired.");
    }
    const user = await this.d.db.appUser.findUniqueOrThrow({ where: { id: s.userId } });
    if (now.getTime() - s.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
      await this.d.db.appSession.update({ where: { id: s.id }, data: { lastSeenAt: now } });
    }
    return { id: user.id, email: user.email, platformAdmin: user.platformAdmin, sessionId: s.id };
  }

  /**
   * A principal for a signed-in user in one organisation: their own (`WeaveOS-Organisation`,
   * scopes from their role) or, for a platform admin, any (`WeaveOS-On-Behalf-Of`, every scope).
   */
  async member(
    user: SessionUser,
    opts: { organisation?: string; onBehalfOf?: string },
  ): Promise<Principal & { role: Role | null }> {
    if (opts.onBehalfOf) {
      if (!user.platformAdmin) {
        throw new AuthError(
          "FORBIDDEN",
          "Only WeaveOS platform admins can act for another organisation.",
        );
      }
      const org = await this.d.db.organisation.findUnique({ where: { id: opts.onBehalfOf } });
      if (!org || org.mode !== this.mode) {
        throw new AuthError("FORBIDDEN", "No such organisation in this environment.");
      }
      return {
        organisationId: org.id,
        mode: this.mode,
        scopes: new Set(scopesOfRole.owner),
        actor: { kind: "user", id: user.id, email: user.email },
        onBehalfOf: true,
        role: null,
      };
    }
    if (!opts.organisation) {
      throw new AuthError(
        "FORBIDDEN",
        "Say which organisation with the WeaveOS-Organisation header.",
      );
    }
    const m = await this.d.db.member.findUnique({
      where: { organisationId_userId: { organisationId: opts.organisation, userId: user.id } },
    });
    if (!m) throw new AuthError("FORBIDDEN", "You are not a member of that organisation.");
    const role = m.role as Role;
    return {
      organisationId: m.organisationId,
      mode: this.mode,
      scopes: new Set(scopesOfRole[role]),
      actor: { kind: "user", id: user.id, email: user.email },
      onBehalfOf: false,
      role,
    };
  }

  /**
   * Make a one-time sign-in token for `email`. Returns null when the address has asked too
   * often (the caller still answers 202, so the reply never tells whether it exists).
   */
  async magicLink(email: string): Promise<string | null> {
    const address = email.trim().toLowerCase();
    const now = this.d.now();
    const recent = await this.d.db.magicLink.count({
      where: { email: address, createdAt: { gt: new Date(now.getTime() - MAGIC_LINK_TTL_MS) } },
    });
    if (recent >= MAGIC_LINKS_PER_WINDOW) return null;
    const token = randomToken(43);
    await this.d.db.magicLink.create({
      data: {
        email: address,
        tokenHash: sha256(token),
        expiresAt: new Date(now.getTime() + MAGIC_LINK_TTL_MS),
        createdAt: now,
      },
    });
    return token;
  }

  /**
   * Exchange a sign-in token for a session, once. Creates the user on first sign-in. Must run
   * in a transaction (`db` is a transaction client), so a token is never used twice.
   */
  async signIn(token: string): Promise<{ sessionToken: string; user: SessionUser }> {
    const now = this.d.now();
    const rows = await this.d.db.$queryRaw<Array<{ id: string; email: string }>>`
      SELECT id, email FROM magic_link
      WHERE token_hash = ${sha256(token)} AND used_at IS NULL AND expires_at > ${now}
      FOR UPDATE`;
    const link = rows[0];
    if (!link)
      throw new AuthError("UNAUTHORIZED", "That sign-in link is invalid, used or expired.");
    await this.d.db.magicLink.update({ where: { id: link.id }, data: { usedAt: now } });
    return this.#startSession(link.email);
  }

  /**
   * A session for an address an identity provider has verified (Google: see google.ts).
   * Creates the user on first sign-in, keyed by the lower-cased address, so one person has
   * one account whichever way they sign in.
   */
  async signInVerified(email: string): Promise<{ sessionToken: string; user: SessionUser }> {
    return this.#startSession(email.trim().toLowerCase());
  }

  async #startSession(email: string): Promise<{ sessionToken: string; user: SessionUser }> {
    const now = this.d.now();
    const user = await this.d.db.appUser.upsert({
      where: { email },
      create: { email },
      update: {},
    });
    const sessionToken = randomToken(43);
    const s = await this.d.db.appSession.create({
      data: {
        userId: user.id,
        tokenHash: sha256(sessionToken),
        expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
        lastSeenAt: now,
      },
    });
    return {
      sessionToken,
      user: { id: user.id, email: user.email, platformAdmin: user.platformAdmin, sessionId: s.id },
    };
  }

  async signOut(sessionId: string): Promise<void> {
    await this.d.db.appSession.update({
      where: { id: sessionId },
      data: { revokedAt: this.d.now() },
    });
  }
}

/** Throws FORBIDDEN unless the principal holds `scope`. */
export function requireScope(p: Principal, scope: Scope): void {
  if (!p.scopes.has(scope)) {
    throw new AuthError("FORBIDDEN", `This needs the ${scope} scope.`);
  }
}
