import { NextResponse, type NextRequest } from "next/server";
import { TOKEN_COOKIE } from "./lib/cookies";

/**
 * Optimistic gate: no session cookie, no console. Pages still check the session themselves,
 * and a token the API refuses signs the operator out (lib/session.ts, EXPIRED_PATH).
 */
export function proxy(request: NextRequest) {
  if (request.cookies.has(TOKEN_COOKIE)) return NextResponse.next();
  const url = new URL("/sign-in", request.url);
  const next = request.nextUrl.pathname + request.nextUrl.search;
  if (next !== "/") url.searchParams.set("next", next);
  return NextResponse.redirect(url, 303);
}

export const config = {
  matcher: ["/((?!sign-in|sign-out|_next/static|_next/image|favicon.ico|robots.txt).*)"],
};
