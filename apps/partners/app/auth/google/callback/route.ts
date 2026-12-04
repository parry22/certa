import { NextResponse, type NextRequest } from "next/server";
import { WeaveOS, WeaveOSError } from "@weaveos/sdk";
import { apiUrl, appOrigin, cookieOptions, sessionClient } from "../../../../lib/certa";
import { safeNext } from "../../../../lib/format";
import {
  FLOW_COOKIE,
  FLOW_COOKIE_PATH,
  decodeFlow,
  exchangeCode,
  googleClient,
  sameState,
  visitorIp,
} from "../../../../lib/google";
import { KEY_COOKIE, ORG_COOKIE, SESSION_COOKIE } from "../../../../lib/session-cookie";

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
    console.error("[partners] Google sign-in failed:", e instanceof Error ? e.message : String(e));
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
  if (orgs.length === 0) {
    // First sign-in: name the organisation from the email, so the keys page opens at once.
    try {
      const org = await sessionClient(signedIn.sessionToken).account.createOrganisation(
        { name: organisationNameFromEmail(signedIn.me.email) },
        { idempotencyKey: `onboard-${signedIn.me.id}` },
      );
      orgId = org.id;
    } catch (e) {
      console.error("[partners] first sign-in set-up failed:", e);
    }
  }
  const res = to(orgId ? next : `/sign-in/organisation?next=${encodeURIComponent(next)}`);
  res.cookies.set(SESSION_COOKIE, signedIn.sessionToken, cookieOptions());
  // One way in at a time: the key cookie would otherwise outlive this session.
  res.cookies.delete(KEY_COOKIE);
  if (orgId) res.cookies.set(ORG_COOKIE, orgId, cookieOptions());
  else res.cookies.delete(ORG_COOKIE);
  return res;
}

const PERSONAL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
]);

/** "ana@acme-labs.io" → "Acme Labs"; "ana.lee@gmail.com" → "Ana Lee". Renamable later. */
function organisationNameFromEmail(email: string): string {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  const label = PERSONAL_DOMAINS.has(domain) ? local.replace(/\+.*$/, "") : domain.split(".")[0];
  const words = (label ?? "").split(/[\s._-]+/).filter(Boolean);
  return (words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ") || "My organisation").slice(
    0,
    120,
  );
}
