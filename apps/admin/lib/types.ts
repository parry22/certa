/**
 * Shapes the admin API answers with (services/api/src/app.ts). Kept here, not imported from
 * the API, so the console never bundles server packages.
 */

/** One difference a reconciliation run found (packages/hedging/src/reconcile.ts). */
export interface Mismatch {
  kind: "chain_vs_db" | "exposure" | "escrow" | "pool_reserve" | "venue_vs_fills" | (string & {});
  subject: string;
  field: string;
  expected: string;
  actual: string;
}

export interface ReconciliationRun {
  id: string;
  startedAt: string;
  finishedAt: string;
  checked: { locks: number; pairs: number; venues: number };
  mismatches: Mismatch[];
  riskEventId: string | null;
  reviewedBy: string | null;
  reviewReason: string | null;
  reviewedAt: string | null;
}

export const INTEREST_KINDS = ["runway", "pool", "demo", "partners"] as const;
export type InterestKind = (typeof INTEREST_KINDS)[number];

export function isInterestKind(v: unknown): v is InterestKind {
  return typeof v === "string" && (INTEREST_KINDS as readonly string[]).includes(v);
}

/** A waitlist sign-up or demo request (GET /admin/site-interest). */
export interface SiteInterest {
  id: string;
  kind: string;
  email: string;
  company: string | null;
  volume: string | null;
  message: string | null;
  locale: string | null;
  source: string | null;
  createdAt: string;
}

export interface SiteInterestPage {
  data: SiteInterest[];
  nextCursor: string | null;
}
