/**
 * Product analytics through self-hosted Umami (W10), the same instance as the website. The
 * script loads only when NEXT_PUBLIC_UMAMI_SRC and a website id are set; the docs may use
 * their own (NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID) or share the site's. Without it, `track`
 * does nothing.
 */

/** Every event the docs send. Neither carries the email, organisation or key. */
export interface DocsEvents {
  signup_started: undefined;
  sandbox_key_created: undefined;
}

type Props<E extends keyof DocsEvents> = DocsEvents[E] extends undefined ? [] : [DocsEvents[E]];

interface Umami {
  track: (event: string, data?: Record<string, string | number | boolean>) => unknown;
}

declare global {
  interface Window {
    umami?: Umami;
  }
}

/** Sends one event to Umami; a no-op on the server, without the script, or when it is blocked. */
export function track<E extends keyof DocsEvents>(event: E, ...props: Props<E>): void {
  if (typeof window === "undefined") return;
  const umami = window.umami;
  if (!umami || typeof umami.track !== "function") return;
  try {
    void umami.track(event, props[0]);
  } catch {
    // Analytics must never break the page.
  }
}

export interface UmamiScript {
  src: string;
  websiteId: string;
}

/** The Umami script to load, or null when the source or a website id is unset. */
export function umamiScript(
  env: Record<string, string | undefined> = {
    NEXT_PUBLIC_UMAMI_SRC: process.env.NEXT_PUBLIC_UMAMI_SRC,
    NEXT_PUBLIC_UMAMI_WEBSITE_ID: process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID,
    NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID: process.env.NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID,
  },
): UmamiScript | null {
  const src = env.NEXT_PUBLIC_UMAMI_SRC?.trim();
  const websiteId =
    env.NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID?.trim() || env.NEXT_PUBLIC_UMAMI_WEBSITE_ID?.trim();
  return src && websiteId ? { src, websiteId } : null;
}
