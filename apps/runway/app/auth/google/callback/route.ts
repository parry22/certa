import { NextResponse, type NextRequest } from "next/server";
import { WeaveOS, WeaveOSError } from "@weaveos/sdk";
import {
  CUSTOMER_COOKIE,
  KEY_COOKIE,
  ORG_COOKIE,
  SESSION_COOKIE,
  apiUrl,
  appOrigin,
  cookieOptions,
} from "../../../../lib/certa";
import { safeNext } from "../../../../lib/next-path";
import {
  FLOW_COOKIE,
  FLOW_COOKIE_PATH,
  decodeFlow,
  exchangeCode,
  googleClient,
  sameState,
  visitorIp,
} from "../../../../lib/google";

/**
 * Google sends the browser back here with a one-time code. Check the state against this
 * browser's flow cookie, exchange the code (with the PKCE verifier) for an ID token, and swap
 * that for a WeaveOS session. Then choose the organisation: the only one, or ask.
 */
export async function GET(request: NextRequest) {
  const origin = appOrigin();
  const to = (path: string) => {
    const res = NextResponse.redirect(new URL(path, origin));
    res.cookies.set(FLOW_COOKIE, "", { path: FLOW_COOKIE_PATH, maxAge: 0 });
    return res;
  };
  const client = googleClient();
  if (!client) return to("/sign-in?reason=google_off");
  const p = request.nextUrl.searchParams;
  const flow = decodeFlow(request.cookies.get(FLOW_COOKIE)?.value);
  if (!flow || !sameState(p.get("state"), flow.state)) return to("/sign-in?reason=google_failed");
  if (p.get("error")) {
    return to(
      `/sign-in?reason=${p.get("error") === "access_denied" ? "google_cancelled" : "google_failed"}`,
    );
  }
  const code = p.get("code");
  if (!code) return to("/sign-in?reason=google_failed");

  let signedIn: Awaited<ReturnType<typeof WeaveOS.signInWithGoogle>>;
  try {
    const idToken = await exchangeCode(client, origin, code, flow);
    signedIn = await WeaveOS.signInWithGoogle(
      apiUrl(),
      { idToken },
      { forwardedFor: visitorIp(request.headers), timeoutMs: 20_000 },
    );
  } catch (e) {
    console.error("[runway] Google sign-in failed:", e instanceof Error ? e.message : String(e));
    const reason =
      e instanceof WeaveOSError
        ? e.status === 401
          ? "google_refused"
          : "google_unavailable"
        : "google_failed";
    return to(`/sign-in?reason=${reason}`);
  }

  const orgs = signedIn.me.organisations;
  const next = safeNext(flow.next);
  const res = to(
    orgs.length === 1 ? next : `/sign-in/organisation?next=${encodeURIComponent(next)}`,
  );
  res.cookies.set(SESSION_COOKIE, signedIn.sessionToken, cookieOptions());
  // One way in at a time: the key cookie would otherwise outlive this session.
  res.cookies.delete(KEY_COOKIE);
  // The company is a customer of one organisation: look it up again in this one.
  res.cookies.delete(CUSTOMER_COOKIE);
  if (orgs.length === 1) res.cookies.set(ORG_COOKIE, orgs[0]!.id, cookieOptions());
  else res.cookies.delete(ORG_COOKIE);
  return res;
}
