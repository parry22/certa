import type { Cta } from "./analytics";
import { messages, type Messages } from "./i18n";
import { RUNWAY_NEW_LOCK_URL, SIGNUP_URL } from "./links";

/**
 * The hero's two paths (owner decision of 2026-12-05, replacing D3's three): lock a rate in the
 * app (primary), or get API keys (developers). The pool has its own page and "Book a demo"
 * stays in the header and the final call to action. Each has its own `cta` value.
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
  ];
}
