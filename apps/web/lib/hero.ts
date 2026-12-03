import type { Cta } from "./analytics";
import { messages, type Messages } from "./i18n";
import { POOL_WAITLIST_URL, RUNWAY_NEW_LOCK_URL, SIGNUP_URL } from "./links";

/**
 * The hero's three paths (W3, owner decision D3 of 2026-12-04): start a Runway Lock, get a
 * sandbox key, or join the pool waitlist. "Book a demo" stays in the header and the final
 * call to action. Each has its own `cta` value for `cta_clicked`.
 */
export interface HeroCta {
  cta: Extract<Cta, `hero_${string}`>;
  href: string;
  label: string;
}

export function heroCtas(t: Messages = messages()): HeroCta[] {
  return [
    { cta: "hero_lock_runway", href: RUNWAY_NEW_LOCK_URL, label: t.cta.lockRunway },
    { cta: "hero_sandbox_key", href: SIGNUP_URL, label: t.cta.sandboxKey },
    { cta: "hero_pool_waitlist", href: POOL_WAITLIST_URL, label: t.cta.poolWaitlist },
  ];
}
