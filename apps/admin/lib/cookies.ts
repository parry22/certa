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

/** Where a signed-in operator may be sent after sign-in: same-site paths only. */
export function safeNext(raw: unknown): string {
  if (typeof raw !== "string") return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  if (raw.startsWith("/sign-in") || raw.startsWith("/sign-out")) return "/";
  return raw;
}
