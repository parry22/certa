/**
 * The dashboard's session: the partner's sandbox API key, in an httpOnly cookie that only
 * this app's server reads. Shared by the proxy (route gate) and lib/certa.ts.
 */
export const KEY_COOKIE = "certa_app_key";
export const KEY_MAX_AGE_SECONDS = 7 * 86_400;
