/**
 * The dashboard's only way to the API. Server only: the partner's key lives in an httpOnly
 * cookie that this module reads and writes, and it never goes back to the browser.
 */
import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Certa, type Page, type PageParams } from "@certa/sdk";
import { explainError, type Result } from "./errors";
import { keyInfo, type Mode } from "./format";
import { KEY_COOKIE, KEY_MAX_AGE_SECONDS } from "./session-cookie";

/** The sandbox API the dashboard talks to. */
export function apiUrl(): string {
  return (process.env.CERTA_API_URL || "http://localhost:4000").replace(/\/+$/, "");
}

export function clientFor(apiKey: string): Certa {
  return new Certa({ apiKey, baseUrl: apiUrl(), maxRetries: 1, timeoutMs: 20_000 });
}

/** Store the key (server actions and route handlers only). */
export async function storeKey(apiKey: string): Promise<void> {
  (await cookies()).set(KEY_COOKIE, apiKey, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: KEY_MAX_AGE_SECONDS,
  });
}

export async function clearKey(): Promise<void> {
  (await cookies()).delete({ name: KEY_COOKIE, path: "/" });
}

export interface Session {
  certa: Certa;
  /** What the browser may see of the key: its prefix and mode. */
  key: { prefix: string; mode: Mode };
}

/** The signed-in session, or null. */
export async function session(): Promise<Session | null> {
  const raw = (await cookies()).get(KEY_COOKIE)?.value;
  const info = raw ? keyInfo(raw) : null;
  if (!raw || !info) return null;
  return { certa: clientFor(raw), key: info };
}

/** The session, or a redirect to sign-in. */
export async function requireSession(): Promise<Session> {
  const s = await session();
  if (!s) redirect("/sign-in");
  return s;
}

const isUnauthorized = (e: unknown) =>
  typeof e === "object" && e !== null && "status" in e && (e as { status: unknown }).status === 401;

/**
 * Run an API call for a page or action. A rejected key sends the partner to sign in again;
 * any other error comes back in plain language.
 */
export async function call<T>(fn: () => Promise<T>): Promise<Result<T>> {
  let data: T;
  try {
    data = await fn();
  } catch (e) {
    if (isUnauthorized(e)) redirect("/sign-in?reason=expired");
    console.error("[partners] API call failed:", e);
    return { ok: false, error: explainError(e) };
  }
  return { ok: true, data };
}

/** Every item of a list, up to `cap` items; `complete` is false when there were more. */
export async function collect<T>(
  list: (p: PageParams) => Promise<Page<T>>,
  cap = 2_000,
): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await list({ limit: 100, ...(startingAfter ? { startingAfter } : {}) });
    items.push(...page.data);
    if (!page.hasMore || !page.nextCursor) return { items, complete: true };
    if (items.length >= cap) return { items, complete: false };
    startingAfter = page.nextCursor;
  }
}
