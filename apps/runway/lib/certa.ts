/**
 * The signed-in API client. Server only: the sandbox key, or the Google session's token, lives
 * in an httpOnly cookie and is read here, never sent to the browser after sign-in.
 */
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { WeaveOS, WeaveOSError, type Me } from "@weaveos/sdk";
import { configuredUrl } from "./hosting";

export const KEY_COOKIE = "certa_app_key";
/** The API's session token from Google sign-in, and the organisation it acts in. */
export const SESSION_COOKIE = "certa_app_session";
export const ORG_COOKIE = "certa_app_org";
/** The id of "your company" (a customer under the key's organisation). Not a secret. */
export const CUSTOMER_COOKIE = "certa_app_customer";
const WEEK_SECONDS = 7 * 24 * 3600;

export function apiUrl(): string {
  return configuredUrl("CERTA_API_URL", process.env.CERTA_API_URL, "http://localhost:4000");
}

/** This app's own origin, for Google's redirect URI and redirects (never the Host header). */
export function appOrigin(): string {
  return configuredUrl(
    "NEXT_PUBLIC_CERTA_RUNWAY_URL",
    process.env.NEXT_PUBLIC_CERTA_RUNWAY_URL,
    "http://localhost:3001",
  );
}

export function clientFor(apiKey: string): WeaveOS {
  return new WeaveOS({ apiKey, baseUrl: apiUrl() });
}

/** A client for a Google session, acting in `organisation` (none: account routes only). */
export function sessionClient(token: string, organisation?: string): WeaveOS {
  return new WeaveOS({
    session: { token, ...(organisation ? { organisation } : {}) },
    baseUrl: apiUrl(),
  });
}

export const cookieOptions = () => ({
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  secure: process.env.NODE_ENV === "production",
  maxAge: WEEK_SECONDS,
});

export async function readKey(): Promise<string | null> {
  return (await cookies()).get(KEY_COOKIE)?.value || null;
}

/** A key or a Google session cookie is present (checked by the API on each call). */
export async function hasSession(): Promise<boolean> {
  const jar = await cookies();
  return Boolean(jar.get(KEY_COOKIE)?.value || jar.get(SESSION_COOKIE)?.value);
}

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

/** The client for this request: a Google session in its organisation, or the key. */
export async function getCerta(): Promise<WeaveOS | null> {
  const g = await googleSession();
  if (g?.organisation) return sessionClient(g.token, g.organisation.id);
  const key = await readKey();
  return key ? clientFor(key) : null;
}

/** The client for this request, or a redirect to sign-in (or to choose an organisation). */
export async function requireCerta(next = "/locks"): Promise<WeaveOS> {
  const certa = await getCerta();
  if (certa) return certa;
  const to = encodeURIComponent(next);
  if (await googleSession()) redirect(`/sign-in/organisation?next=${to}`);
  redirect(`/sign-in?next=${to}`);
}

/** Store the key (server actions only). Ends any Google session here and forgets the company. */
export async function storeKey(key: string): Promise<void> {
  const jar = await cookies();
  jar.set(KEY_COOKIE, key, cookieOptions());
  for (const name of [SESSION_COOKIE, ORG_COOKIE, CUSTOMER_COOKIE]) jar.delete(name);
}

/** Act in this organisation (server actions only); its company is looked up afresh. */
export async function storeOrganisation(id: string): Promise<void> {
  const jar = await cookies();
  jar.set(ORG_COOKIE, id, cookieOptions());
  jar.delete(CUSTOMER_COOKIE);
}

export async function clearSession(): Promise<void> {
  const jar = await cookies();
  for (const name of [KEY_COOKIE, SESSION_COOKIE, ORG_COOKIE, CUSTOMER_COOKIE]) jar.delete(name);
}

export async function readCustomerId(): Promise<string | null> {
  return (await cookies()).get(CUSTOMER_COOKIE)?.value || null;
}

/** Remember the company's customer id (server actions only). */
export async function rememberCustomerId(id: string): Promise<void> {
  (await cookies()).set(CUSTOMER_COOKIE, id, cookieOptions());
}

/** Who is signed in, for "signed in as": the Google account, or the key's last four. */
export async function signedInAs(): Promise<
  { kind: "google"; email: string; organisation: string } | { kind: "key"; hint: string } | null
> {
  const g = await googleSession();
  if (g?.organisation) {
    return { kind: "google", email: g.me.email, organisation: g.organisation.name };
  }
  const key = await readKey();
  return key ? { kind: "key", hint: key.slice(-4) } : null;
}
