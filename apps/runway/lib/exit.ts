/**
 * Early exit with a price bound. The preview's `cost` goes back as `maxCost` on confirm: if the
 * API's fresh price is higher it answers `PRICE_MOVED` and changes nothing, with the new cost in
 * `detail.cost`. We then show that cost and ask again; we never retry on our own.
 */
import { WeaveOSError } from "@weaveos/sdk";

/** The spec's Amount: integer minor units. */
const AMOUNT_RE = /^(0|[1-9][0-9]{0,30})$/;

export const isAmount = (v: unknown): v is string => typeof v === "string" && AMOUNT_RE.test(v);

/** The new cost from a `PRICE_MOVED` refusal, or null for any other error. */
export function movedCost(e: unknown): string | null {
  if (!(e instanceof WeaveOSError) || e.code !== "PRICE_MOVED") return null;
  const cost = e.detail?.cost;
  return isAmount(cost) ? cost : null;
}
