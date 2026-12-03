import { NextResponse, type NextRequest } from "next/server";
import { ACTOR_COOKIE, TOKEN_COOKIE, sessionCookie } from "../../lib/cookies";

function signedOut(request: NextRequest, reason: "expired" | "signed-out") {
  const res = NextResponse.redirect(new URL(`/sign-in?reason=${reason}`, request.url), 303);
  for (const name of [TOKEN_COOKIE, ACTOR_COOKIE]) {
    res.cookies.set(name, "", { ...sessionCookie(), maxAge: 0 });
  }
  res.headers.set("Cache-Control", "no-store");
  return res;
}

/** The sign-out button. */
export function POST(request: NextRequest) {
  return signedOut(request, "signed-out");
}

/** Pages redirect here when the API answers 401: a Server Component cannot clear cookies. */
export function GET(request: NextRequest) {
  const reason =
    request.nextUrl.searchParams.get("reason") === "expired" ? "expired" : "signed-out";
  return signedOut(request, reason);
}
