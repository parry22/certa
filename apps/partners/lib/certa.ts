/**
 * The dashboard's only way to the API. Server only: the partner's key, or their Google
 * session's token, lives in an httpOnly cookie that this module reads and writes, and it never
 * goes back to the browser.
 */
import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { WeaveOS, WeaveOSError, type Me, type Page, type PageParams } from "@weaveos/sdk";
import { explainError, type Result } from "./errors";
import { keyInfo, type Mode } from "./format";
import { configuredUrl } from "./hosting";
import { KEY_COOKIE, KEY_MAX_AGE_SECONDS, ORG_COOKIE, SESSION_COOKIE } from "./session-cookie";

/** The sandbox API the dashboard talks to. */
export function apiUrl(): string {
  return configuredUrl("CERTA_API_URL", process.env.CERTA_API_URL, "http://localhost:4000");
}

/** This app's own origin, for Google's redirect URI and redirects (never the Host header). */
export function appOrigin(): string {
  return configuredUrl(
    "NEXT_PUBLIC_CERTA_PARTNERS_URL",
    process.env.NEXT_PUBLIC_CERTA_PARTNERS_URL,
    "http://localhost:3003",
  );
}

const OPTS = { maxRetries: 1, timeoutMs: 20_000 };

export function clientFor(apiKey: string): WeaveOS {
  return new WeaveOS({ apiKey, baseUrl: apiUrl(), ...OPTS });
}

/** A client for a Google session, acting in `organisation` (none: account routes only). */
export function sessionClient(token: string, organisation?: string): WeaveOS {
  return new WeaveOS({
    session: { token, ...(organisation ? { organisation } : {}) },
    baseUrl: apiUrl(),
    ...OPTS,
  });
}

export const cookieOptions = (maxAge = KEY_MAX_AGE_SECONDS) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  secure: process.env.NODE_ENV === "production",
  maxAge,
});

/** Store the key (server actions and route handlers only), ending any Google session here. */
export async function storeKey(apiKey: string): Promise<void> {
  const jar = await cookies();
  jar.set(KEY_COOKIE, apiKey, cookieOptions());
  jar.delete(SESSION_COOKIE);
  jar.delete(ORG_COOKIE);
}

/** Choose the organisation a Google session acts in (server actions only). */
export async function storeOrganisation(id: string): Promise<void> {
  (await cookies()).set(ORG_COOKIE, id, cookieOptions());
}

/** Forget every way in. The API session itself is ended by signOut (session-actions.ts). */
export async function clearKey(): Promise<void> {
  const jar = await cookies();
  for (const name of [KEY_COOKIE, SESSION_COOKIE, ORG_COOKIE]) jar.delete({ name, path: "/" });
}

export type Role = Me["organisations"][number]["role"];

export type Session =
  | {
      kind: "key";
      certa: WeaveOS;
      /** What the browser may see of the key: its prefix and mode. */
      key: { prefix: string; mode: Mode };
    }
  | {
      kind: "user";
      certa: WeaveOS;
      email: string;
      organisation: { id: string; name: string; mode: Mode; role: Role };
    };

/** The Google session's token, the user, and the chosen organisation if it is still theirs. */
export const googleSession = cache(
  async (): Promise<{
    token: string;
    me: Me;
    organisation: Me["organisations"][number] | null;
  } | null> => {
    const jar = await cookies();
    const token = jar.get(SESSION_COOKIE)?.value;
    if (!token) return null;
    let me: Me;
    try {
      me = await sessionClient(token).account.me();
    } catch (e) {
      // Expired or revoked: signed out. Anything else is an error worth showing.
      if (e instanceof WeaveOSError && e.status === 401) return null;
      throw e;
    }
    const chosen = jar.get(ORG_COOKIE)?.value;
    return { token, me, organisation: me.organisations.find((o) => o.id === chosen) ?? null };
  },
);

/**
 * The signed-in session, or null. A Google session without an organisation chosen yet is
 * null here; requireSession sends it to choose one.
 */
export async function session(): Promise<Session | null> {
  const g = await googleSession();
  if (g?.organisation) {
    const o = g.organisation;
    return {
      kind: "user",
      certa: sessionClient(g.token, o.id),
      email: g.me.email,
      organisation: { id: o.id, name: o.name, mode: o.mode, role: o.role },
    };
  }
  const raw = (await cookies()).get(KEY_COOKIE)?.value;
  const info = raw ? keyInfo(raw) : null;
  if (!raw || !info) return null;
  return { kind: "key", certa: clientFor(raw), key: info };
}

/** The session, or a redirect to sign-in (or to choose an organisation). */
export async function requireSession(): Promise<Session> {
  const s = await session();
  if (s) return s;
  if (await googleSession()) redirect("/sign-in/organisation");
  redirect("/sign-in");
}

/** Who is signed in, for the header and pages: a key prefix or an email and organisation. */
export function signedInAs(s: Session): string {
  return s.kind === "key" ? `${s.key.prefix}…` : `${s.email} · ${s.organisation.name}`;
}

export const sessionMode = (s: Session): Mode =>
  s.kind === "key" ? s.key.mode : s.organisation.mode;

/** Owners and admins hold the admin scope: they may create and revoke keys. */
export const canManageKeys = (s: Session) =>
  s.kind === "user" && (s.organisation.role === "owner" || s.organisation.role === "admin");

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
