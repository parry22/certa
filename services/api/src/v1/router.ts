/**
 * Every /v1 route goes through here, so the conventions hold everywhere:
 *
 *   1. The route must exist in the OpenAPI spec (decision P10); the request is validated
 *      against it before any handler runs.
 *   2. Authentication: an API key, or a session for WeaveOS's own apps (P4); then the scope.
 *   3. A request limit per key or user (P11).
 *   4. POSTs claim their Idempotency-Key, run in one transaction with the stored response,
 *      and replay that response for 24 hours.
 *   5. Errors leave in one shape.
 *   6. A platform admin's request for another organisation (WeaveOS-On-Behalf-Of) is audited:
 *      one row per read, whatever it answered; a write is audited by its handler where it
 *      audits, else by the router, and a refused write by the router.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Prisma, PrismaClient } from "@certa/db";
import { operations, specValidator, type SpecOperation } from "@certa/api-spec";
import {
  Auth,
  AuthError,
  Idempotency,
  SESSION_COOKIE,
  addressKey,
  audit,
  requestHash,
  requireScope,
  safeError,
  type Db,
  type Principal,
  type RequestLimiter,
  type Scope,
  type SessionUser,
} from "@certa/platform";
import { ApiError, errorBody } from "./errors.js";

export interface Reply {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  /** What an idempotent replay returns instead of `body`, when `body` holds a one-time secret. */
  replayBody?: unknown;
}

export interface Call<B = unknown, P = Record<string, string>, Q = Record<string, unknown>> {
  body: B;
  params: P;
  query: Q;
  headers: Record<string, string | string[] | undefined>;
  /** Set for routes that act in an organisation. */
  principal: Principal;
  /** Set when the caller signed in (session); null for API keys. */
  user: SessionUser | null;
  /** The database, inside the idempotent transaction for POSTs. */
  db: Db;
  now: Date;
  requestId: string;
  req: FastifyRequest;
}

export type Access =
  /**
   * An API key, or a session in one organisation. `customerToken`: a customer token from the
   * Lock button widget is accepted too (its principal then carries `customerId`).
   */
  | { kind: "principal"; scope: Scope; customerToken?: boolean }
  /** A signed-in user, no organisation needed (account routes). */
  | { kind: "user" }
  /** A signed-in user in one organisation, with a scope (keys, members). */
  | { kind: "member"; scope: Scope }
  | { kind: "public" };

export interface RouterDeps {
  db: PrismaClient;
  env: string;
  now: () => Date;
  limiter: RequestLimiter;
  docsBase: string;
  /** Mark the session cookie Secure (everywhere but local http). */
  secureCookies: boolean;
}

const NO_PRINCIPAL = undefined as unknown as Principal;

/**
 * Before the WeaveOS rename the request headers were `Certa-Organisation` and
 * `Certa-On-Behalf-Of`, and the session cookie `certa_session`. Still read, so clients built
 * on the old names keep working; the new names win when both are sent.
 */
const LEGACY_SESSION_COOKIE = "certa_session";
const LEGACY_HEADERS = ["organisation", "on-behalf-of"] as const;

/** Copy a legacy `certa-*` header to its `weaveos-*` name, before the spec validates it. */
function adoptLegacyHeaders(req: FastifyRequest): void {
  for (const h of LEGACY_HEADERS) {
    const legacy = req.headers[`certa-${h}`];
    if (legacy !== undefined && req.headers[`weaveos-${h}`] === undefined) {
      req.headers[`weaveos-${h}`] = legacy;
    }
  }
}

function cookie(req: FastifyRequest, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export const sessionCookie = (token: string, secure: boolean, maxAgeSeconds = 7 * 86_400) =>
  `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;

const header = (req: FastifyRequest, name: string) => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

export class V1Router {
  readonly #ops = new Map<string, SpecOperation>();
  readonly #validator = specValidator();
  readonly #registered = new Set<string>();

  constructor(
    private readonly app: FastifyInstance,
    private readonly d: RouterDeps,
  ) {
    for (const op of operations()) this.#ops.set(op.operationId, op);
  }

  /** The operations in the spec that have no handler yet (should be none). */
  missing(): string[] {
    return [...this.#ops.keys()].filter((id) => !this.#registered.has(id));
  }

  /**
   * Register the handler for `operationId`, at the method and path the spec gives it. A POST
   * runs in one transaction with its stored idempotent response, unless `transaction` is
   * false: for a handler that waits on the network (the quote engine reads the chain and the
   * price feeds) and whose effect is harmless to repeat, so no pooled connection is held
   * while it waits. Its response is stored after it returns.
   */
  op<B = unknown, P = Record<string, string>, Q = Record<string, unknown>>(
    operationId: string,
    access: Access,
    handler: (c: Call<B, P, Q>) => Promise<Reply>,
    opts: { transaction?: boolean } = {},
  ): void {
    const op = this.#ops.get(operationId);
    if (!op) throw new Error(`${operationId} is not in the OpenAPI spec`);
    this.#registered.add(operationId);
    this.app.route({
      method: op.method.toUpperCase() as "GET",
      url: op.route,
      handler: async (req, reply) => {
        const requestId = req.id;
        try {
          const out = await this.#run(op, access, req, handler as never, opts.transaction ?? true);
          for (const [k, v] of Object.entries(out.headers ?? {})) void reply.header(k, v);
          return reply.code(out.status).send(out.body);
        } catch (e) {
          return this.sendError(reply, e, requestId);
        }
      },
    });
  }

  sendError(reply: FastifyReply, e: unknown, requestId: string) {
    const err = toApiError(e);
    // The short message only: viem errors carry the RPC URL, which may hold a provider key.
    if (err.status >= 500) reply.log.error({ error: safeError(e) }, "request failed");
    for (const [k, v] of Object.entries(err.headers)) void reply.header(k, v);
    return reply.code(err.status).send(errorBody(err, requestId, this.d.docsBase));
  }

  /** One audit row for a request made on behalf of another organisation (decision P4). */
  #recordOnBehalf(
    db: Db,
    action: "on_behalf_of.read" | "on_behalf_of.write",
    op: SpecOperation,
    p: Principal,
    req: FastifyRequest,
    status: number,
  ) {
    return audit(db, p, action, `organisation:${p.organisationId}${req.url.split("?")[0]}`, {
      after: { operationId: op.operationId, query: req.query ?? {}, status, requestId: req.id },
    });
  }

  /**
   * Run a read made on behalf of another organisation, then audit it (decision P4): the admin
   * as actor, the resource read as target, what it answered. One row per request, refusals
   * included, never one per item listed.
   */
  async #auditedRead(
    op: SpecOperation,
    p: Principal,
    req: FastifyRequest,
    run: () => Promise<Reply>,
  ): Promise<Reply> {
    const record = (status: number) =>
      this.#recordOnBehalf(this.d.db, "on_behalf_of.read", op, p, req, status);
    try {
      const out = await run();
      await record(out.status);
      return out;
    } catch (e) {
      await record(toApiError(e).status);
      throw e;
    }
  }

  async #run(
    op: SpecOperation,
    access: Access,
    req: FastifyRequest,
    handler: (c: Call) => Promise<Reply>,
    transaction: boolean,
  ): Promise<Reply> {
    const now = this.d.now();
    adoptLegacyHeaders(req);
    const problems = this.#validator.request(op.operationId, {
      params: req.params as Record<string, unknown>,
      query: req.query as Record<string, unknown>,
      headers: req.headers as Record<string, unknown>,
      body: req.body,
    });
    if (problems.length > 0) {
      const first = problems[0]!;
      throw new ApiError(
        400,
        "INVALID_REQUEST",
        `${first.field} ${first.message}.`,
        first.field.replace(/^(body|query|path|header)\./, ""),
        { problems },
      );
    }

    const auth = new Auth({ db: this.d.db, env: this.d.env, now: () => now });
    let principal: Principal = NO_PRINCIPAL;
    let user: SessionUser | null = null;
    const bearer = header(req, "authorization")?.replace(/^Bearer\s+/i, "");
    const onBehalfOf = header(req, "weaveos-on-behalf-of");
    const sessionToken = cookie(req, SESSION_COOKIE) ?? cookie(req, LEGACY_SESSION_COOKIE);
    const organisation = header(req, "weaveos-organisation");

    if (access.kind !== "public") {
      if (bearer && access.kind === "principal") {
        if (onBehalfOf) {
          throw new AuthError(
            "FORBIDDEN",
            "WeaveOS-On-Behalf-Of works with a session, not an API key.",
          );
        }
        if (bearer.startsWith("ct_")) {
          if (!access.customerToken) {
            throw new AuthError(
              "FORBIDDEN",
              "A customer token can only quote, lock and read for its customer. Call this from your server with an API key.",
            );
          }
          principal = await auth.customerToken(bearer, header(req, "origin"));
        } else {
          principal = await auth.apiKey(bearer);
        }
      } else if (sessionToken) {
        user = await auth.session(sessionToken);
        if (access.kind !== "user") {
          principal = await auth.member(user, {
            ...(organisation ? { organisation } : {}),
            ...(onBehalfOf ? { onBehalfOf } : {}),
          });
        }
      } else {
        throw new AuthError(
          "UNAUTHORIZED",
          access.kind === "principal"
            ? "Send an API key: Authorization: Bearer sk_test_…"
            : "Sign in first.",
        );
      }
      if (access.kind === "principal" || access.kind === "member") {
        requireScope(principal, access.scope);
      }
    }

    const who =
      principal !== NO_PRINCIPAL
        ? `key:${principal.actor.id}`
        : user
          ? `user:${user.id}`
          : `ip:${addressKey(req.ip)}`; // a whole IPv6 /64 counts as one client
    const taken = await this.d.limiter.take(who, now.getTime());
    if (!taken.ok) {
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "Too many requests: at most 100 a second per key (bursts to 200).",
        null,
        undefined,
        { "Retry-After": String(taken.retryAfterSeconds) },
      );
    }

    const call = (db: Db): Call => ({
      body: req.body ?? {},
      params: req.params as Record<string, string>,
      query: req.query as Record<string, unknown>,
      headers: req.headers,
      principal,
      user,
      db,
      now,
      requestId: req.id,
      req,
    });

    if (op.method !== "post") {
      if (principal === NO_PRINCIPAL || !principal.onBehalfOf) return handler(call(this.d.db));
      return this.#auditedRead(op, principal, req, () => handler(call(this.d.db)));
    }

    // POST: claim the key, run in one transaction with the stored response.
    const key = header(req, "idempotency-key")!;
    const scope =
      principal !== NO_PRINCIPAL
        ? `org:${principal.organisationId}:${principal.mode}`
        : user
          ? `user:${user.id}`
          : `ip:${req.ip}`;
    const hash = requestHash("POST", req.url.split("?")[0]!, req.body ?? null);
    const idem = new Idempotency(this.d.db, () => now);
    const claim = await idem.claim(scope, key, hash);
    if (claim.kind === "replay") {
      return {
        status: claim.status,
        body: claim.body,
        headers: { "Idempotent-Replayed": "true" },
      };
    }
    if (claim.kind === "reused") {
      throw new ApiError(
        422,
        "IDEMPOTENCY_KEY_REUSED",
        "That Idempotency-Key was used for a different request. Use a new key.",
        "Idempotency-Key",
      );
    }
    if (claim.kind === "in_use") {
      throw new ApiError(
        409,
        "IDEMPOTENCY_KEY_IN_USE",
        "A request with that Idempotency-Key is still running. Retry shortly.",
        "Idempotency-Key",
      );
    }
    const stored = (out: Reply) => ("replayBody" in out ? out.replayBody : out.body);
    const onBehalf = principal !== NO_PRINCIPAL && principal.onBehalfOf;
    /**
     * Every write made on behalf of another organisation is audited once (decision P4). Most
     * handlers audit their change themselves, with more detail than the router has; for one
     * that does not (a quote, a sandbox quote expiry) the router writes `on_behalf_of.write`,
     * in the same transaction. Watching the handler's audit_log writes, instead of listing
     * which handlers audit, keeps a new handler from slipping through or writing two rows.
     */
    const runHandler = async (db: Db): Promise<Reply> => {
      if (!onBehalf) return handler(call(db));
      const watched = watchAuditWrites(db);
      const out = await handler(call(watched.db));
      if (!watched.audited()) {
        await this.#recordOnBehalf(db, "on_behalf_of.write", op, principal, req, out.status);
      }
      return out;
    };
    try {
      if (!transaction) {
        const out = await runHandler(this.d.db);
        await idem.finish(scope, key, out.status, stored(out));
        return out;
      }
      return await this.d.db.$transaction(
        async (tx: Prisma.TransactionClient) => {
          const out = await runHandler(tx);
          // Headers are not stored, so a replayed sign-in never hands out the session again,
          // and a one-time secret is stored only as its replayBody (without the secret).
          await new Idempotency(tx, () => now).finish(scope, key, out.status, stored(out));
          return out;
        },
        { timeout: 20_000, maxWait: 5_000 },
      );
    } catch (e) {
      const err = toApiError(e);
      // A refusal is the answer to this request: keep it. Anything else may be retried.
      if (err.status < 500 && err.status !== 401 && err.status !== 429) {
        await idem.finish(scope, key, err.status, errorBody(err, req.id, this.d.docsBase));
      } else {
        await idem.release(scope, key);
      }
      // A refused write on behalf of another organisation is audited too, outside the
      // transaction that rolled back: the attempt is what matters, as for reads.
      if (onBehalf) {
        await this.#recordOnBehalf(this.d.db, "on_behalf_of.write", op, principal, req, err.status);
      }
      throw e;
    }
  }
}

/**
 * `db` as seen by one handler, noting whether the handler wrote to audit_log through it (the
 * `audit` helper and anything else call `auditLog.create`). Methods are bound to the real
 * client, so Prisma never sees the proxy as `this`.
 */
function watchAuditWrites(db: Db): { db: Db; audited: () => boolean } {
  let audited = false;
  const bind = (target: object, k: string | symbol) => {
    const v: unknown = Reflect.get(target, k);
    return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
  };
  const auditLog = new Proxy(db.auditLog, {
    get(t, k) {
      if (k === "create" || k === "createMany" || k === "createManyAndReturn") audited = true;
      return bind(t, k);
    },
  });
  const watched = new Proxy(db, {
    get: (t, k) => (k === "auditLog" ? auditLog : bind(t, k)),
  });
  return { db: watched, audited: () => audited };
}

/** Map anything thrown to the public error shape. */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  if (e instanceof AuthError) return new ApiError(e.status, e.code, e.message);
  const prismaCode = (e as { code?: string } | null)?.code;
  if (prismaCode === "P2002") {
    return new ApiError(409, "CONFLICT", "That already exists.");
  }
  return new ApiError(500, "INTERNAL", "Something went wrong on our side. It has been logged.");
}

export const newRequestId = () => `req_${randomUUID().replace(/-/g, "")}`;
