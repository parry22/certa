/**
 * The site's pages (W6), in navigation order. The sitemap lists these plus published blog
 * posts; the header and footer link each one.
 */
export const PAGES = [
  "/",
  "/crypto-companies",
  "/agencies",
  "/platforms",
  "/pool",
  "/pricing",
  "/security",
  "/legal",
  "/blog",
  "/demo",
] as const;
export type PagePath = (typeof PAGES)[number];

/** The site's own origin, for absolute URLs (sitemap). No domain is bought yet (W14). */
export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_CERTA_WEB_URL || "http://localhost:3000").replace(/\/$/, "");
}
