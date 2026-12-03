/**
 * Session cookie names and settings. No imports, so proxy.ts can use them too.
 *
 * The admin token lives only in an httpOnly cookie: the server reads it to call the admin
 * API, and it is never rendered or sent to browser code.
 */
export const TOKEN_COOKIE = "certa_admin_token";
/** Who is signed in, as typed at sign-in. Recorded as the actor on every review. */
export const ACTOR_COOKIE = "certa_admin_actor";

export const SESSION_SECONDS = 12 * 60 * 60;

export function sessionCookie() {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_SECONDS,
  };
}

const NEXT_BASE = "http://x.invalid";
/** Control characters (C0, DEL, C1) and backslashes: browsers strip or rewrite them in URLs. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const NEXT_UNSAFE = /[\u0000-\u001f\u007f-\u009f\\]/;

/**
 * Where a signed-in operator may be sent after sign-in: same-site paths only. Refuses control
 * characters and backslashes, raw or percent-encoded (`/\t/evil.com` and `/%09/evil.com`
 * resolve to evil.com in a browser), resolves the rest against a throwaway origin and keeps it
 * only if it stays there. Returns path, query and fragment.
 */
export function safeNext(raw: unknown): string {
  if (typeof raw !== "string" || !raw.startsWith("/")) return "/";
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return "/";
  }
  if (NEXT_UNSAFE.test(raw) || NEXT_UNSAFE.test(decoded)) return "/";
  let url: URL;
  try {
    url = new URL(raw, NEXT_BASE);
  } catch {
    return "/";
  }
  // `/.//evil.com` resolves to the path `//evil.com`, which a browser reads as another host.
  if (url.origin !== NEXT_BASE || url.pathname.startsWith("//")) return "/";
  if (url.pathname.startsWith("/sign-in") || url.pathname.startsWith("/sign-out")) return "/";
  return url.pathname + url.search + url.hash;
}
