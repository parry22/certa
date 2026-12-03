import { NextResponse, type NextRequest } from "next/server";
import { KEY_COOKIE, SESSION_COOKIE } from "./lib/session-cookie";

/**
 * Gate the dashboard: without a key or Google session cookie, go to sign-in (and come back
 * after). Pages still check the cookie itself; this only saves a render for visitors who are
 * not signed in.
 */
export function proxy(request: NextRequest) {
  if (request.cookies.has(KEY_COOKIE) || request.cookies.has(SESSION_COOKIE)) {
    return NextResponse.next();
  }
  const url = request.nextUrl.clone();
  url.pathname = "/sign-in";
  url.search = `?next=${encodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    "/overview/:path*",
    "/customers/:path*",
    "/quote/:path*",
    "/locks/:path*",
    "/webhooks/:path*",
    "/events/:path*",
    "/keys/:path*",
  ],
};
