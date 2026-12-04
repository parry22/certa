/**
 * The webhook delivery log on /v1: each delivery of an event to an endpoint, with every HTTP
 * attempt the worker made (outcome, the receiver's status, the error, when it started and ended).
 *
 *   GET /v1/webhooks/{id}/deliveries  an endpoint's deliveries, newest first (admin scope, as the
 *                                     endpoint routes)
 *   GET /v1/events/{id}/deliveries    one event's deliveries, oldest first (read scope, as the
 *                                     event log)
 *
 * Both are scoped to the caller's organisation and mode: another organisation's ids answer 404.
 */
import type { Db, DeliveryStatus, Principal } from "@certa/platform";
import { notFound } from "./errors.js";
import { page, pageArgs, type PageQuery } from "./pagination.js";
import type { V1Router } from "./router.js";

type DeliveryRow = {
  id: string;
  eventId: string;
  endpointId: string;
  status: string;
  attempts: number;
  nextAttemptAt: Date;
  lastStatusCode: number | null;
  lastError: string | null;
  replayOf: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type AttemptRow = {
  deliveryId: string;
  attempt: number;
  outcome: string;
  httpStatus: number | null;
  error: string | null;
  startedAt: Date;
  finishedAt: Date;
  durationMs: number;
};

export const attemptView = (a: AttemptRow) => ({
  attempt: a.attempt,
  outcome: a.outcome,
  httpStatus: a.httpStatus,
  error: a.error,
  startedAt: a.startedAt.toISOString(),
  finishedAt: a.finishedAt.toISOString(),
  durationMs: a.durationMs,
});

export const deliveryView = (d: DeliveryRow, eventType: string, log: AttemptRow[]) => ({
  id: d.id,
  eventId: d.eventId,
  eventType,
  endpointId: d.endpointId,
  status: d.status,
  attempts: d.attempts,
  nextAttemptAt: d.nextAttemptAt.toISOString(),
  lastStatusCode: d.lastStatusCode,
  lastError: d.lastError,
  replayOf: d.replayOf,
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString(),
  log: log.map(attemptView),
});

const mine = (p: Principal) => ({ organisationId: p.organisationId, mode: p.mode });

/** The deliveries with their event types and attempt logs, as the API presents them. */
async function withLogs<T extends DeliveryRow>(db: Db, rows: T[]) {
  const ids = rows.map((r) => r.id);
  const [attempts, events] = await Promise.all([
    db.webhookDeliveryAttempt.findMany({
      where: { deliveryId: { in: ids } },
      orderBy: [{ deliveryId: "asc" }, { attempt: "asc" }],
    }),
    db.event.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.eventId))] } },
      select: { id: true, type: true },
    }),
  ]);
  const typeOf = new Map(events.map((e) => [e.id, e.type]));
  const logOf = new Map<string, AttemptRow[]>();
  for (const a of attempts) logOf.set(a.deliveryId, [...(logOf.get(a.deliveryId) ?? []), a]);
  return (r: T) => deliveryView(r, typeOf.get(r.eventId) ?? "unknown", logOf.get(r.id) ?? []);
}

export function registerDeliveries(r: V1Router): void {
  r.op<unknown, { id: string }, PageQuery & { status?: DeliveryStatus }>(
    "listWebhookDeliveries",
    { kind: "principal", scope: "admin" },
    async (c) => {
      const endpoint = await c.db.webhookEndpoint.findFirst({
        where: { id: c.params.id, ...mine(c.principal) },
        select: { id: true },
      });
      if (!endpoint) throw notFound("webhook endpoint");
      const where = {
        endpointId: endpoint.id,
        ...(c.query.status ? { status: c.query.status } : {}),
      };
      const args = await pageArgs(c.query, (id) =>
        c.db.webhookDelivery.findFirst({
          where: { id, ...where },
          select: { id: true, createdAt: true },
        }),
      );
      const rows = await c.db.webhookDelivery.findMany({
        where: { AND: [where, args.where] },
        orderBy: args.orderBy,
        take: args.take,
      });
      const view = await withLogs(c.db, rows);
      return { status: 200, body: page(rows, c.query, view) };
    },
  );

  r.op<unknown, { id: string }>(
    "listEventDeliveries",
    { kind: "principal", scope: "read" },
    async (c) => {
      const event = await c.db.event.findFirst({
        where: { id: c.params.id, ...mine(c.principal) },
        select: { id: true },
      });
      if (!event) throw notFound("event");
      const rows = await c.db.webhookDelivery.findMany({
        where: { eventId: event.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      const view = await withLogs(c.db, rows);
      return { status: 200, body: { data: rows.map(view) } };
    },
  );
}
