/**
 * The event outbox. An event is written in the same transaction as the change it describes,
 * together with one pending delivery per webhook endpoint that wants it. The delivery worker
 * (webhooks.ts) sends them; GET /v1/events reads the same rows.
 */
import type { Db, Principal } from "./auth.js";
import type { Mode } from "./keys.js";

export const EVENT_TYPES = [
  "quote.expired",
  "lock.created",
  "lock.maturing",
  "lock.settled",
  "lock.cancelled",
  "lock.defaulted",
  /** Window locks (2026-12-04): part of the notional settled early at the locked rate. */
  "lock.drawdown",
  "deposit.low",
  "customer.kyb_updated",
  "hedge_rule.fired",
  "hedge_rule.failed",
  "hedge_rule.due",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface NewEvent {
  organisationId: string;
  mode: Mode;
  type: EventType;
  /** The object the event is about, as the API presents it. */
  data: Record<string, unknown>;
}

/** Record an event and queue its deliveries. Call inside the change's transaction. */
export async function emit(db: Db, e: NewEvent, now: Date): Promise<string> {
  const event = await db.event.create({
    data: {
      organisationId: e.organisationId,
      mode: e.mode,
      type: e.type,
      data: e.data as object,
      createdAt: now,
    },
  });
  await queueDeliveries(db, event.id, e, now);
  return event.id;
}

/** One pending delivery per enabled endpoint of the organisation that wants this type. */
export async function queueDeliveries(
  db: Db,
  eventId: string,
  e: Pick<NewEvent, "organisationId" | "mode" | "type">,
  now: Date,
  replayOf: string | null = null,
): Promise<number> {
  const endpoints = await db.webhookEndpoint.findMany({
    where: {
      organisationId: e.organisationId,
      mode: e.mode,
      enabled: true,
      events: { has: e.type },
    },
    select: { id: true },
  });
  if (endpoints.length === 0) return 0;
  await db.webhookDelivery.createMany({
    data: endpoints.map((ep) => ({
      eventId,
      endpointId: ep.id,
      status: "pending",
      nextAttemptAt: now,
      replayOf,
    })),
  });
  return endpoints.length;
}

/** Who did it, as the audit log records it. */
export function actorOf(p: Principal): string {
  const who = p.actor.kind === "user" ? `user:${p.actor.email}` : `${p.actor.kind}:${p.actor.id}`;
  return p.onBehalfOf ? `${who} on behalf of organisation:${p.organisationId}` : who;
}

/** Append to audit_log (append-only). */
export async function audit(
  db: Db,
  p: Principal | { actor: string },
  action: string,
  target: string,
  change: { before?: unknown; after?: unknown; reason?: string } = {},
): Promise<void> {
  await db.auditLog.create({
    data: {
      actor: "actor" in p && typeof p.actor === "string" ? p.actor : actorOf(p as Principal),
      action,
      target,
      ...(change.before !== undefined ? { before: change.before as object } : {}),
      ...(change.after !== undefined ? { after: change.after as object } : {}),
      ...(change.reason !== undefined ? { reason: change.reason } : {}),
    },
  });
}
