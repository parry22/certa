/**
 * Waitlists and demo requests from WeaveOS's website and apps (Phase 6, decision W8), so they
 * stop using mailto links. Public, in every environment, rate limited per address. Nothing is
 * emailed (no provider is bought): the requests are read back through GET /admin/site-interest
 * until the admin console (Phase 10).
 */
import type { PrismaClient } from "@certa/db";
import { addressKey } from "@certa/platform";
import { ApiError } from "./errors.js";
import type { V1Router } from "./router.js";

export const SITE_INTEREST_KINDS = ["runway", "pool", "demo", "partners"] as const;
export type SiteInterestKind = (typeof SITE_INTEREST_KINDS)[number];

/** Requests per address per hour. */
export const SITE_INTEREST_PER_HOUR = 10;
const HOUR_MS = 3_600_000;

/** Requests per address in a sliding hour; in memory, so per API process. */
export interface IpLimiter {
  /** ok, or how many seconds until the oldest request in the window leaves it. */
  take(ip: string, nowMs: number): { ok: true } | { ok: false; retryAfterSeconds: number };
}

/** The same sliding window as memorySignupLimiter (sandbox.ts), which also says when to retry. */
export function memoryIpLimiter(perHour = SITE_INTEREST_PER_HOUR): IpLimiter {
  const seen = new Map<string, number[]>();
  return {
    take(ip, nowMs) {
      // Forget addresses whose window has passed, so the map stays small.
      if (seen.size > 10_000) {
        for (const [k, ts] of seen) if (ts.every((t) => nowMs - t >= HOUR_MS)) seen.delete(k);
      }
      const recent = (seen.get(ip) ?? []).filter((t) => nowMs - t < HOUR_MS);
      if (recent.length >= perHour) {
        seen.set(ip, recent);
        const wait = recent[0]! + HOUR_MS - nowMs;
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(wait / 1000)) };
      }
      recent.push(nowMs);
      seen.set(ip, recent);
      return { ok: true };
    },
  };
}

interface InterestBody {
  kind: SiteInterestKind;
  email: string;
  company?: string;
  volume?: string;
  message?: string;
  locale?: string;
  source?: string;
}

export function registerSite(r: V1Router, d: { interests: IpLimiter }): void {
  r.op<InterestBody>("createSiteInterest", { kind: "public" }, async (c) => {
    // By /64 for IPv6: see addressKey.
    const taken = d.interests.take(addressKey(c.req.ip), c.now.getTime());
    if (!taken.ok) {
      throw new ApiError(
        429,
        "RATE_LIMITED",
        `At most ${SITE_INTEREST_PER_HOUR} requests an hour from one address.`,
        null,
        undefined,
        { "Retry-After": String(taken.retryAfterSeconds) },
      );
    }
    const b = c.body;
    const row = await c.db.siteInterest.create({
      data: {
        kind: b.kind,
        email: b.email.trim().toLowerCase(),
        company: b.company ?? null,
        volume: b.volume ?? null,
        message: b.message ?? null,
        locale: b.locale ?? null,
        source: b.source ?? null,
        createdAt: c.now,
      },
    });
    // Never the email: logs are kept longer and read more widely than the table.
    c.req.log.info({ siteInterest: row.id, kind: row.kind }, "site interest received");
    return { status: 202, body: { received: true } };
  });
}

/** The admin list's cursor: the last row's id, base64url, so callers treat it as opaque. */
const encodeCursor = (id: string) => Buffer.from(id, "utf8").toString("base64url");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function decodeCursor(cursor: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  const id = Buffer.from(cursor, "base64url").toString("utf8");
  return UUID.test(id) ? id : null;
}

/** Newest first, one page; for GET /admin/site-interest. */
export async function listSiteInterest(
  db: PrismaClient,
  q: { kind?: SiteInterestKind; limit: number; afterId?: string },
) {
  const rows = await db.siteInterest.findMany({
    where: q.kind ? { kind: q.kind } : {},
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: q.limit + 1,
    ...(q.afterId ? { cursor: { id: q.afterId }, skip: 1 } : {}),
  });
  const page = rows.slice(0, q.limit);
  return {
    data: page.map((r) => ({
      id: r.id,
      kind: r.kind,
      email: r.email,
      company: r.company,
      volume: r.volume,
      message: r.message,
      locale: r.locale,
      source: r.source,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
  };
}
