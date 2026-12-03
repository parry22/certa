/**
 * "Continue with Google": the OAuth authorization-code flow with PKCE, run on this app's
 * server (decision "Google sign-in", docs/decisions.md). The browser only carries Google's
 * one-time code; the client secret, the PKCE verifier and the ID token stay on this server,
 * and the ID token goes straight to the Certa API, which checks Google's signature itself and
 * answers with a session. Pure helpers, so they can be tested without Next.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

/** The flow in progress: state, PKCE verifier, nonce and where to go after. */
export const FLOW_COOKIE = "certa_google_flow";
/** Only the two Google routes need it. */
export const FLOW_COOKIE_PATH = "/auth/google";
/** Long enough to pick an account, short enough that a stale flow cannot be resumed. */
export const FLOW_MAX_AGE_SECONDS = 600;

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

/** The app's Google OAuth client, or null: then the sign-in page shows no Google button. */
export function googleClient(
  env: Record<string, string | undefined> = process.env,
): GoogleClient | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Must be registered on the OAuth client in Google Cloud Console, exactly. */
export const redirectUri = (origin: string) => `${origin}/auth/google/callback`;

export interface Flow {
  state: string;
  verifier: string;
  nonce: string;
  /** A path on this app (checked when the flow starts). */
  next: string;
}

const random = () => randomBytes(32).toString("base64url");

export function newFlow(next: string): Flow {
  return { state: random(), verifier: random(), nonce: random(), next };
}

/** RFC 7636 S256: base64url(sha256(verifier)). */
export const challengeOf = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

export function authorizationUrl(client: GoogleClient, origin: string, flow: Flow): string {
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri(origin),
    response_type: "code",
    scope: "openid email",
    state: flow.state,
    code_challenge: challengeOf(flow.verifier),
    code_challenge_method: "S256",
    nonce: flow.nonce,
    // Let people with several Google accounts pick the one for work.
    prompt: "select_account",
  });
  return `${AUTHORIZE_URL}?${params}`;
}

export const encodeFlow = (f: Flow) => Buffer.from(JSON.stringify(f)).toString("base64url");

export function decodeFlow(raw: string | undefined): Flow | null {
  if (!raw) return null;
  try {
    const f = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<Flow>;
    const ok = [f.state, f.verifier, f.nonce, f.next].every(
      (v) => typeof v === "string" && v.length > 0 && v.length <= 2_000,
    );
    return ok ? (f as Flow) : null;
  } catch {
    return null;
  }
}

/** The state Google sent back is the one this browser's flow started with (timing-safe). */
export function sameState(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class GoogleFlowError extends Error {}

/**
 * Exchange the code for Google's ID token. The token comes straight from Google over TLS, so
 * reading its nonce unverified is sound here; the API checks the signature before trusting it.
 */
export async function exchangeCode(
  client: GoogleClient,
  origin: string,
  code: string,
  flow: Flow,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: redirectUri(origin),
      code_verifier: flow.verifier,
    }),
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => ({}))) as { id_token?: unknown; error?: unknown };
  if (!res.ok || typeof body.id_token !== "string") {
    // Google's error code only (invalid_grant, invalid_client…): never the request.
    throw new GoogleFlowError(`Google refused the code: ${res.status} ${String(body.error ?? "")}`);
  }
  let nonce: unknown;
  try {
    nonce = (
      JSON.parse(Buffer.from(body.id_token.split(".")[1] ?? "", "base64url").toString("utf8")) as {
        nonce?: unknown;
      }
    ).nonce;
  } catch {
    nonce = undefined;
  }
  if (nonce !== flow.nonce) throw new GoogleFlowError("The ID token is not for this sign-in.");
  return body.id_token;
}

/**
 * The visitor's IP, forwarded to the API as X-Forwarded-For so its per-address limit counts
 * visitors rather than this server (as apps/web/lib/visitor-ip.ts). The API believes it only
 * from addresses in its API_TRUST_PROXY.
 */
export function visitorIp(headers: { get(name: string): string | null }): string | null {
  for (const v of [headers.get("x-forwarded-for")?.split(",")[0], headers.get("x-real-ip")]) {
    const t = v?.trim();
    if (t && t.length <= 64 && isIP(t) !== 0) return t;
  }
  return null;
}

/** Why sign-in ended back on the sign-in page, in words (the `reason` query parameter). */
export const SIGN_IN_REASONS: Record<string, string> = {
  expired: "Your session or key is no longer accepted. Sign in again.",
  google_off: "Google sign-in is not set up on this server. Use a sandbox key instead.",
  google_cancelled: "Google sign-in was cancelled. Nothing changed.",
  google_failed: "Google sign-in did not complete. Try again from this page.",
  google_refused:
    "The API did not accept the Google sign-in. Use an account whose email Google has verified.",
  google_unavailable: "The sign-in service could not be reached. Try again in a minute.",
};
