/**
 * Product analytics through self-hosted Umami (W10). The script loads only when both
 * NEXT_PUBLIC_UMAMI_SRC and NEXT_PUBLIC_UMAMI_WEBSITE_ID are set, honours Do Not Track, and
 * sets no cookies. Without it, `track` does nothing.
 */

/** Calls to action whose clicks are counted, as the `cta` property of `cta_clicked`. */
export type Cta =
  | "header_book_demo"
  | "hero_lock_runway"
  | "hero_sandbox_key"
  | "hero_pool_waitlist"
  | "calculator_lock"
  | "faq_book_demo"
  | "footer_book_demo";

/** Every event the site sends, with its properties. */
export interface SiteEvents {
  calculator_used: undefined;
  cta_clicked: { cta: Cta };
}

type Props<E extends keyof SiteEvents> = SiteEvents[E] extends undefined ? [] : [SiteEvents[E]];

interface Umami {
  track: (event: string, data?: Record<string, string | number | boolean>) => unknown;
}

declare global {
  interface Window {
    umami?: Umami;
  }
}

/** Sends one event to Umami; a no-op on the server, without the script, or when it is blocked. */
export function track<E extends keyof SiteEvents>(event: E, ...props: Props<E>): void {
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

/** The Umami script to load, or null when either variable is unset. */
export function umamiScript(
  env: Record<string, string | undefined> = {
    NEXT_PUBLIC_UMAMI_SRC: process.env.NEXT_PUBLIC_UMAMI_SRC,
    NEXT_PUBLIC_UMAMI_WEBSITE_ID: process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID,
  },
): UmamiScript | null {
  const src = env.NEXT_PUBLIC_UMAMI_SRC?.trim();
  const websiteId = env.NEXT_PUBLIC_UMAMI_WEBSITE_ID?.trim();
  return src && websiteId ? { src, websiteId } : null;
}
