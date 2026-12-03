/**
 * Navigation targets across the Certa platform. Each app's URL comes from a NEXT_PUBLIC_
 * variable (inlined at build time), with the local development port as the default.
 */
export const LINKS = {
  runway: process.env.NEXT_PUBLIC_CERTA_RUNWAY_URL ?? "http://localhost:3001",
  pool: process.env.NEXT_PUBLIC_CERTA_POOL_URL ?? "http://localhost:3002",
  partners: process.env.NEXT_PUBLIC_CERTA_PARTNERS_URL ?? "http://localhost:3003",
  docs: process.env.NEXT_PUBLIC_CERTA_DOCS_URL ?? "http://localhost:3010",
  /** Demo booking page (W9), shown on /demo only when set. */
  booking: process.env.NEXT_PUBLIC_CERTA_BOOKING_URL || undefined,
} as const;

/** Sandbox sign-up on the developer docs: ends with a test key on screen. */
export const SIGNUP_URL = `${LINKS.docs.replace(/\/$/, "")}/signup`;

/** A new lock in the Runway Lock app, nothing prefilled (the hero's "Lock your runway"). */
export const RUNWAY_NEW_LOCK_URL = `${LINKS.runway.replace(/\/$/, "")}/new`;

/** The pool waitlist on the Pool app. */
export const POOL_WAITLIST_URL = `${LINKS.pool.replace(/\/$/, "")}/#waitlist`;

/** Kinds of interest the site records (POST /v1/site/interest). */
export const INTEREST_KINDS = ["runway", "pool", "demo", "partners"] as const;
export type InterestKind = (typeof INTEREST_KINDS)[number];

export function isInterestKind(v: unknown): v is InterestKind {
  return typeof v === "string" && (INTEREST_KINDS as readonly string[]).includes(v);
}

/** The demo / onboarding form, preselected for a kind of interest. */
export function demoHref(kind: InterestKind = "demo"): string {
  return `/demo?kind=${kind}`;
}

/**
 * A new lock in the Runway Lock app, prefilled: `amountWhole` is whole USDC (no decimals),
 * `tenorSeconds` the time to maturity. The customer delivers USDC and receives EURC.
 */
export function runwayNewLockHref(amountWhole: bigint, tenorSeconds: number): string {
  const q = new URLSearchParams({
    amount: amountWhole.toString(),
    tenorSeconds: String(tenorSeconds),
    side: "sell_base",
  });
  return `${LINKS.runway.replace(/\/$/, "")}/new?${q.toString()}`;
}
