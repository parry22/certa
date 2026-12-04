/**
 * Checks for Route Handlers that change state. Server Functions get Next's own CSRF check
 * (Origin against Host); Route Handlers get none, so they call these.
 */

/**
 * True when a state-changing request comes from this console's own pages: the browser's
 * `Origin` names the same host as the request (`X-Forwarded-Host`, else `Host`), as Next
 * checks for Server Functions. Without an `Origin` (older browsers on same-origin requests),
 * `Sec-Fetch-Site: same-origin` is accepted; with neither, the request is refused.
 */
export function isSameOrigin(headers: Headers): boolean {
  const host = (headers.get("x-forwarded-host") ?? headers.get("host"))?.split(",")[0]?.trim();
  const origin = headers.get("origin");
  if (origin === null) return headers.get("sec-fetch-site") === "same-origin";
  if (!host || origin === "null") return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export type ExpiredSignOut = "clear" | "keep" | "no-session";

/**
 * What `GET /sign-out?reason=expired` does. Pages send the operator there when the API
 * answered 401, but a GET can be triggered by any link, so the session is cleared only when
 * the API refuses the saved token now. A token it still accepts (or an API that cannot be
 * reached) keeps the session.
 */
export function expiredSignOut(
  token: string | undefined,
  check: { ok: true } | { ok: false; error: { reason: string } } | null,
): ExpiredSignOut {
  if (!token) return "no-session";
  if (check && !check.ok && check.error.reason === "unauthorized") return "clear";
  return "keep";
}
