/**
 * The signed-in API client. Server only: the sandbox key lives in an httpOnly cookie and is
 * read here, never sent to the browser after sign-in.
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Certa } from "@certa/sdk";

export const KEY_COOKIE = "certa_app_key";
/** The id of "your company" (a customer under the key's organisation). Not a secret. */
export const CUSTOMER_COOKIE = "certa_app_customer";
const WEEK_SECONDS = 7 * 24 * 3600;

export function apiUrl(): string {
  return (process.env.CERTA_API_URL || "http://localhost:4000").replace(/\/+$/, "");
}

export function clientFor(apiKey: string): Certa {
  return new Certa({ apiKey, baseUrl: apiUrl() });
}

const cookieOptions = () => ({
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  secure: process.env.NODE_ENV === "production",
  maxAge: WEEK_SECONDS,
});

export async function readKey(): Promise<string | null> {
  return (await cookies()).get(KEY_COOKIE)?.value || null;
}

export async function getCerta(): Promise<Certa | null> {
  const key = await readKey();
  return key ? clientFor(key) : null;
}

/** The client for this request, or a redirect to sign-in. */
export async function requireCerta(next = "/locks"): Promise<Certa> {
  const certa = await getCerta();
  if (!certa) redirect(`/sign-in?next=${encodeURIComponent(next)}`);
  return certa;
}

/** Store the key (server actions only). Clears any company remembered for another key. */
export async function storeKey(key: string): Promise<void> {
  const jar = await cookies();
  jar.set(KEY_COOKIE, key, cookieOptions());
  jar.delete(CUSTOMER_COOKIE);
}

export async function clearSession(): Promise<void> {
  const jar = await cookies();
  jar.delete(KEY_COOKIE);
  jar.delete(CUSTOMER_COOKIE);
}

export async function readCustomerId(): Promise<string | null> {
  return (await cookies()).get(CUSTOMER_COOKIE)?.value || null;
}

/** Remember the company's customer id (server actions only). */
export async function rememberCustomerId(id: string): Promise<void> {
  (await cookies()).set(CUSTOMER_COOKIE, id, cookieOptions());
}

/** The last four characters of the stored key, for "signed in as". */
export async function keyHint(): Promise<string | null> {
  const key = await readKey();
  return key ? key.slice(-4) : null;
}
