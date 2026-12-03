/**
 * The dashboard's session, in httpOnly cookies that only this app's server reads. Shared by
 * the proxy (route gate) and lib/certa.ts. One of two ways in:
 * - a partner's sandbox API key (KEY_COOKIE), pasted or from a sandbox sign-up;
 * - a Google sign-in: the API's session token (SESSION_COOKIE) and the organisation chosen
 *   (ORG_COOKIE). Only this way can manage API keys: a key can never mint keys.
 */
export const KEY_COOKIE = "certa_app_key";
export const SESSION_COOKIE = "certa_app_session";
export const ORG_COOKIE = "certa_app_org";
/** The API's sessions last 7 days (and end after 12 idle hours). */
export const KEY_MAX_AGE_SECONDS = 7 * 86_400;
