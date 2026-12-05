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
  sessionClient,
} from "../../../../lib/certa";
import { safeNext } from "../../../../lib/next-path";
import { countryFromHeaders, onboard } from "../../../../lib/onboarding";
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
 * that for a WeaveOS session. Then choose the organisation: the only one, or ask. A first
 * sign-in gets its organisation, company and test funds at once, with nothing to fill in.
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
  let orgId = orgs.length === 1 ? orgs[0]!.id : null;
  let customerId: string | null = null;
  if (orgs.length === 0) {
    try {
      const token = signedIn.sessionToken;
      const made = await onboard(
        (org) => sessionClient(token, org),
        signedIn.me,
        countryFromHeaders(request.headers),
      );
      orgId = made.organisationId;
      customerId = made.customerId;
    } catch (e) {
      // Fall back to the form, which names the organisation by hand.
      console.error("[runway] first sign-in set-up failed:", e);
    }
  }
  const res = to(orgId ? next : `/sign-in/organisation?next=${encodeURIComponent(next)}`);
  res.cookies.set(SESSION_COOKIE, signedIn.sessionToken, cookieOptions());
  // One way in at a time: the key cookie would otherwise outlive this session.
  res.cookies.delete(KEY_COOKIE);
  // The company is a customer of one organisation: look it up again in this one.
  if (customerId) res.cookies.set(CUSTOMER_COOKIE, customerId, cookieOptions());
  else res.cookies.delete(CUSTOMER_COOKIE);
  if (orgId) res.cookies.set(ORG_COOKIE, orgId, cookieOptions());
  else res.cookies.delete(ORG_COOKIE);
  return res;
}
