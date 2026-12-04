const BASE = "http://x.invalid";
/** Control characters (C0, DEL, C1) and backslashes: browsers strip or rewrite them in URLs. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\\]/;

/**
 * Where to go after signing in: only a path on this app, never another origin or sign-in.
 * Refuses control characters and backslashes, raw or percent-encoded (`/\t/evil.com` and
 * `/%09/evil.com` resolve to evil.com in a browser), resolves the rest against a throwaway
 * origin and keeps it only if it stays there. Returns path, query and fragment.
 */
export function safeNext(next: unknown, fallback = "/locks"): string {
  if (typeof next !== "string" || !next.startsWith("/")) return fallback;
  let decoded: string;
  try {
    decoded = decodeURIComponent(next);
  } catch {
    return fallback;
  }
  if (UNSAFE.test(next) || UNSAFE.test(decoded)) return fallback;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return fallback;
  }
  // `/.//evil.com` resolves to the path `//evil.com`, which a browser reads as another host.
  if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback;
  if (url.pathname.startsWith("/sign-in")) return fallback;
  return url.pathname + url.search + url.hash;
}

/**
 * `?next=` from a page's search params, checked once on the server. Every use on the page (the
 * hidden form field, the Google link, the link after sign-up) gets the checked value, never the
 * raw one: the sign-up answer used to link to the raw value after a weaker "one leading slash"
 * test, which `/\evil.com` passes and browsers read as `//evil.com`.
 */
export function nextFromQuery(value: string | string[] | undefined, fallback = "/locks"): string {
  return safeNext(typeof value === "string" ? value : null, fallback);
}
