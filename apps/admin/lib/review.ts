import type { ReconciliationRun } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The run to confirm as reviewed after `?reviewed=<id>`, or null. Anyone can put that in a
 * link, so the confirmation shows only for a run id that is no longer waiting for review, and
 * never while the list could not be loaded.
 */
export function confirmedReview(
  reviewed: unknown,
  unreviewed: readonly ReconciliationRun[] | null,
): string | null {
  if (typeof reviewed !== "string" || !UUID.test(reviewed) || unreviewed === null) return null;
  const id = reviewed.toLowerCase();
  return unreviewed.some((r) => r.id.toLowerCase() === id) ? null : reviewed;
}
