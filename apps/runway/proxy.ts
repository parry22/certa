import { NextResponse, type NextRequest } from "next/server";

/**
 * Unsigned visitors to app pages go to sign-in, keeping where they were going (with its
 * query, so the website's deep links into /new survive). The key itself is checked by the
 * API on every call; this only looks for the cookie.
 */
export function proxy(request: NextRequest) {
  if (request.cookies.get("certa_app_key")?.value) return NextResponse.next();
  const url = request.nextUrl.clone();
  const next = `${request.nextUrl.pathname}${request.nextUrl.search}`;
  url.pathname = "/sign-in";
  url.search = `?next=${encodeURIComponent(next)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/locks/:path*", "/new", "/schedule", "/account"],
};
