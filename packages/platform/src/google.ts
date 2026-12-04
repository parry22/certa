/**
 * "Sign in with Google" for WeaveOS's own apps (replaces the magic-link email, which has no
 * sender). The app runs the OAuth code flow and sends the ID token it got from Google; this
 * checks that Google signed it, for one of our OAuth clients, recently, for a verified
 * address. Only then is the address trusted as the user's identity.
 */
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { AuthError } from "./auth.js";

/** Google's signing keys. jose caches them and fetches again only for a key id it lacks. */
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
/** Google issues ID tokens under both spellings. */
export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
/** Clock difference allowed between Google and us, for exp and iat. */
const CLOCK_SKEW_S = 60;
/** Google's ID tokens live one hour; refuse anything claiming to be older. */
const MAX_TOKEN_AGE_S = 3_600 + CLOCK_SKEW_S;

export interface GoogleIdentity {
  /** Lower-cased, and verified by Google. */
  email: string;
  /** Google's stable account id (`sub`). */
  subject: string;
}

/** Google's keys could not be fetched: not the caller's fault, so not a 401. */
export class GoogleUnavailableError extends Error {}

export interface GoogleVerifierOptions {
  /** The OAuth client ids whose tokens are accepted (GOOGLE_CLIENT_IDS). */
  clientIds: readonly string[];
  /** Where the signing keys come from. Default: Google's JWKS, cached. Tests pass local keys. */
  keys?: JWTVerifyGetKey;
}

/** Parse GOOGLE_CLIENT_IDS: a comma list. Empty or unset: Google sign-in is off. */
export function googleClientIds(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** The failures that mean "this token is not good", as opposed to "we could not check". */
const REFUSALS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
];

export class GoogleIdTokens {
  readonly #clientIds: string[];
  readonly #keys: JWTVerifyGetKey;

  constructor(opts: GoogleVerifierOptions) {
    if (opts.clientIds.length === 0) throw new Error("Google sign-in needs a client id.");
    this.#clientIds = [...opts.clientIds];
    this.#keys = opts.keys ?? createRemoteJWKSet(new URL(GOOGLE_JWKS_URL));
  }

  /**
   * The verified identity in an ID token, or AuthError UNAUTHORIZED. RS256 only (Google signs
   * with RSA; refusing other algorithms rules out `none` and key-confusion tricks).
   */
  async verify(idToken: string, now: Date): Promise<GoogleIdentity> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(idToken, this.#keys, {
        algorithms: ["RS256"],
        issuer: GOOGLE_ISSUERS,
        audience: this.#clientIds,
        clockTolerance: CLOCK_SKEW_S,
        maxTokenAge: MAX_TOKEN_AGE_S,
        currentDate: now,
        requiredClaims: ["iss", "aud", "exp", "iat", "sub", "email"],
      }));
    } catch (e) {
      if (e instanceof errors.JWTExpired) {
        throw new AuthError("UNAUTHORIZED", "That Google sign-in has expired. Sign in again.");
      }
      if (REFUSALS.some((E) => e instanceof E)) {
        throw new AuthError("UNAUTHORIZED", "That Google sign-in could not be verified.");
      }
      throw new GoogleUnavailableError(
        `Could not check the Google sign-in: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    // maxTokenAge also makes jose refuse an iat in the future (beyond the skew).
    // Google has sent this as a string in the past; anything but true is not verified.
    const verified = payload.email_verified === true || payload.email_verified === "true";
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    if (!verified || !email.includes("@") || email.length > 254) {
      throw new AuthError(
        "UNAUTHORIZED",
        "Google has not verified that email address. Verify it with Google, then sign in again.",
      );
    }
    return { email, subject: String(payload.sub) };
  }
}
