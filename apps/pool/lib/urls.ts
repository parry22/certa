/**
 * Where the pool app links to and posts to. The localhost defaults are for `next dev` only: a
 * hosted build (Vercel, NODE_ENV=production) never falls back to localhost, because a link to
 * the visitor's own machine, or a server call to the app server's own port 4000, is always
 * wrong there. Unset in production means "not configured", and the page says so.
 */
type Env = Readonly<Record<string, string | undefined>>;

const trimUrl = (v: string | undefined) => (v ?? "").trim().replace(/\/+$/, "");
const isDev = (env: Env) => env.NODE_ENV !== "production";

/** The website (NEXT_PUBLIC_CERTA_WEB_URL), or null when a hosted build has none. */
export function siteUrl(env: Env = process.env): string | null {
  // Server only (the page is a server component), so the runtime value is read.
  const v = trimUrl(env.NEXT_PUBLIC_CERTA_WEB_URL);
  if (v) return v;
  return isDev(env) ? "http://localhost:3000" : null;
}

/** The WeaveOS API for server-to-server calls (CERTA_API_URL), or null when a hosted build has none. */
export function apiBaseUrl(env: Env = process.env): string | null {
  const v = trimUrl(env.CERTA_API_URL);
  if (v) return v;
  return isDev(env) ? "http://localhost:4000" : null;
}
