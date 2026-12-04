import type { EventType } from "@certa-fx/sdk";

/** Every event type in the API spec, with what it means. */
export const EVENT_TYPES = [
  { type: "lock.created", label: "A lock was created on-chain" },
  { type: "lock.maturing", label: "A lock is close to maturity" },
  { type: "lock.settled", label: "A lock settled" },
  { type: "lock.cancelled", label: "A lock was cancelled" },
  { type: "lock.defaulted", label: "A lock defaulted" },
  { type: "lock.drawdown", label: "Part of a window lock settled early" },
  { type: "deposit.low", label: "A customer's deposit is running low" },
  { type: "customer.kyb_updated", label: "A customer's checks changed status" },
  { type: "quote.expired", label: "A quote expired unused" },
  { type: "hedge_rule.fired", label: "A hedge rule locked a payment" },
  { type: "hedge_rule.failed", label: "A hedge rule could not lock a payment" },
  { type: "hedge_rule.due", label: "A hedge rule's payment is due for a quote" },
] as const satisfies ReadonlyArray<{ type: EventType; label: string }>;

/** Fails to compile if the spec gains an event type this list lacks. */
export type MissingEventTypes = Exclude<EventType, (typeof EVENT_TYPES)[number]["type"]>;
export const ALL_EVENT_TYPES_LISTED: MissingEventTypes extends never ? true : never = true;

export function isEventType(v: unknown): v is EventType {
  return typeof v === "string" && EVENT_TYPES.some((e) => e.type === v);
}
