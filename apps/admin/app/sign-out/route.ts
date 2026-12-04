import { NextResponse, type NextRequest } from "next/server";
import { listUnreviewedRuns } from "../../lib/admin-api";
import { ACTOR_COOKIE, TOKEN_COOKIE, sessionCookie } from "../../lib/cookies";
import { expiredSignOut, isSameOrigin } from "../../lib/request-guard";

function redirectTo(request: NextRequest, path: string) {
  const res = NextResponse.redirect(new URL(path, request.url), 303);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

function signedOut(request: NextRequest, reason: "expired" | "signed-out") {
  const res = redirectTo(request, `/sign-in?reason=${reason}`);
  for (const name of [TOKEN_COOKIE, ACTOR_COOKIE]) {
    res.cookies.set(name, "", { ...sessionCookie(), maxAge: 0 });
  }
  return res;
}

/** The sign-out button. Only from this console's own pages: another site cannot sign you out. */
export function POST(request: NextRequest) {
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("Sign out from the console's own page.", {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    });
  }
  return signedOut(request, "signed-out");
}

/**
 * Pages redirect here when the API answers 401: a Server Component cannot clear cookies. Any
 * link can reach a GET, so the session is cleared only if the API refuses the token now.
 */
export async function GET(request: NextRequest) {
  const token = request.cookies.get(TOKEN_COOKIE)?.value;
  const check = token ? await listUnreviewedRuns(token) : null;
  switch (expiredSignOut(token, check)) {
    case "clear":
      return signedOut(request, "expired");
    case "no-session":
      return redirectTo(request, "/sign-in");
    case "keep":
      return redirectTo(request, "/");
  }
}
