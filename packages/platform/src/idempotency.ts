/**
 * Idempotency-Key handling (brief: "Replaying a POST with the same idempotency key never
 * creates a second lock"). The first request with a key claims it atomically (one INSERT …
 * ON CONFLICT DO NOTHING), so two concurrent requests can never both run. Its response is
 * stored and replayed for 24 hours; the same key with a different request is refused.
 */
import { Prisma } from "@certa/db";
import type { Db } from "./auth.js";
import { sha256 } from "./secrets.js";

export const IDEMPOTENCY_TTL_MS = 24 * 3_600_000;
/** A claim this old with no response is taken to be from a crashed request. */
const STALE_RUNNING_MS = 5 * 60_000;

export type Claim =
  | { kind: "new" }
  | { kind: "replay"; status: number; body: unknown }
  /** The key was used for a different request. */
  | { kind: "reused" }
  /** The first request with this key is still running. */
  | { kind: "in_use" };

/** JSON with object keys sorted, so the same body always hashes the same. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export const requestHash = (method: string, path: string, body: unknown) =>
  sha256(`${method.toUpperCase()} ${path}\n${canonicalJson(body ?? null)}`);

export class Idempotency {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date,
  ) {}

  async claim(scope: string, key: string, hash: string): Promise<Claim> {
    const now = this.now();
    const expires = new Date(now.getTime() + IDEMPOTENCY_TTL_MS);
    const inserted = await this.db.$executeRaw`
      INSERT INTO idempotency_key
        (id, scope, key, request_hash, state, expires_at, created_at, updated_at)
      VALUES (gen_random_uuid(), ${scope}, ${key}, ${hash}, 'running', ${expires}, ${now}, ${now})
      ON CONFLICT (scope, key) DO NOTHING`;
    if (inserted === 1) return { kind: "new" };

    const row = await this.db.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
    if (!row) return this.claim(scope, key, hash); // deleted in between: try again
    const takeOver = async (where: object) => {
      const n = await this.db.idempotencyKey.updateMany({
        where: { id: row.id, ...where },
        data: {
          requestHash: hash,
          state: "running",
          responseStatus: null,
          responseBody: Prisma.DbNull,
          expiresAt: expires,
        },
      });
      return n.count === 1;
    };
    if (row.expiresAt <= now && (await takeOver({ expiresAt: { lte: now } }))) {
      return { kind: "new" };
    }
    if (row.requestHash !== hash) return { kind: "reused" };
    if (row.state === "done") {
      return { kind: "replay", status: row.responseStatus ?? 200, body: row.responseBody };
    }
    const stale = new Date(now.getTime() - STALE_RUNNING_MS);
    if (
      row.updatedAt <= stale &&
      (await takeOver({ state: "running", updatedAt: { lte: stale } }))
    ) {
      return { kind: "new" };
    }
    return { kind: "in_use" };
  }

  /** Store the response to replay. */
  async finish(scope: string, key: string, status: number, body: unknown): Promise<void> {
    await this.db.idempotencyKey.update({
      where: { scope_key: { scope, key } },
      data: {
        state: "done",
        responseStatus: status,
        responseBody: body === undefined || body === null ? Prisma.JsonNull : (body as object),
      },
    });
  }

  /** Forget a claim whose request failed unexpectedly, so the client can retry it. */
  async release(scope: string, key: string): Promise<void> {
    await this.db.idempotencyKey.deleteMany({ where: { scope, key, state: "running" } });
  }

  /** Delete records past their 24 hours. */
  async sweep(): Promise<number> {
    return (await this.db.idempotencyKey.deleteMany({ where: { expiresAt: { lte: this.now() } } }))
      .count;
  }
}
