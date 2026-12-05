import { NextResponse, type NextRequest } from "next/server";
import { appOrigin } from "../../../lib/certa";
import { safeNext } from "../../../lib/next-path";
import {
  FLOW_COOKIE,
  FLOW_COOKIE_PATH,
  FLOW_MAX_AGE_SECONDS,
  authorizationUrl,
  encodeFlow,
  googleClient,
  newFlow,
} from "../../../lib/google";

/**
 * "Continue with Google": remember this browser's flow (state, PKCE verifier, nonce) in a
 * short-lived httpOnly cookie, then send the browser to Google's consent screen.
 */
export function GET(request: NextRequest) {
  const origin = appOrigin();
  const client = googleClient();
  if (!client) return NextResponse.redirect(new URL("/sign-in?reason=google_off", origin));
  // Google returns to the configured origin only, and the flow cookie belongs to the host that
  // set it. Started on any other host (an old *.vercel.app address, www vs apex), the callback
  // would find no cookie and fail: restart the flow on the configured origin first.
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (host && host !== new URL(origin).host) {
    return NextResponse.redirect(new URL(`/auth/google${request.nextUrl.search}`, origin));
  }
  const flow = newFlow(safeNext(request.nextUrl.searchParams.get("next")));
  const res = NextResponse.redirect(authorizationUrl(client, origin, flow));
  // Lax: sent on Google's top-level redirect back to the callback, never on cross-site posts.
  res.cookies.set(FLOW_COOKIE, encodeFlow(flow), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: FLOW_COOKIE_PATH,
    maxAge: FLOW_MAX_AGE_SECONDS,
  });
  return res;
}
