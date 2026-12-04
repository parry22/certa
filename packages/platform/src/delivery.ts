/**
 * The webhook delivery worker (decision P9). The keeper calls `deliverDue` on a timer; any
 * number of keepers may run it at once.
 *
 * Claiming: one statement picks due pending deliveries with `FOR UPDATE SKIP LOCKED` and, in
 * the same statement, leases them: `attempts` goes up by one and `next_attempt_at` moves to the
 * end of the lease. Another worker skips rows that are locked and no longer sees leased rows as
 * due, so a delivery is sent by one worker at a time. No transaction is held during the HTTP
 * call.
 *
 * Restart-safe: if a worker dies mid-send, the lease runs out and the delivery is due again
 * (delivery is at least once; receivers dedupe by event id). Every write after the send is
 * fenced on the claimed `attempts`, so a worker whose lease ran out cannot overwrite a newer
 * attempt's result.
 *
 * Signing: with the endpoint's current secret and, until `previousExpiresAt`, the secret
 * before the last rotation too (one `v1` each), so receivers can switch secrets without
 * missing a delivery.
 *
 * Retries: after failed attempt n the next is `backoffMs(n)` later (1, 5, 30 minutes, then 2,
 * 6, 12 hours). A delivery is failed for good once its next attempt would fall more than
 * RETRY_WINDOW_MS (24 hours) after the event (after the replay request, for a replay).
 * Deliveries to a disabled or deleted endpoint are cancelled.
 *
 * The delivery log: every HTTP attempt is recorded in `webhook_delivery_attempt` (outcome
 * `delivered` or `failed`, the receiver's status, the error, start and end), whatever happens to
 * the fenced write after it, since the attempt reached the receiver either way. Recording never
 * fails a delivery: an error writing the log row goes to `onLogError` and is dropped.
 */
import type { PrismaClient } from "@certa/db";
import type { SecretBox } from "./secrets.js";
import {
  DELIVERY_TIMEOUT_MS,
  RETRY_WINDOW_MS,
  backoffMs,
  send as httpSend,
  sign,
  type Resolver,
  type SendResult,
  type UrlPolicy,
} from "./webhooks.js";

/** pending, then succeeded, failed (gave up after 24 hours) or cancelled (endpoint disabled). */
export type DeliveryStatus = "pending" | "succeeded" | "failed" | "cancelled";

type EventRow = { id: string; type: string; mode: string; createdAt: Date; data: unknown };

/** An event as the API presents it (GET /v1/events/{id}) and as webhooks deliver it. */
export const eventView = (e: EventRow) => ({
  id: e.id,
  type: e.type,
  mode: e.mode,
  createdAt: e.createdAt.toISOString(),
  data: e.data as Record<string, unknown>,
});

export type Sender = (
  url: string,
  body: string,
  signature: string,
  policy: UrlPolicy,
  resolve?: Resolver,
) => Promise<SendResult>;

export interface DeliverOptions {
  /** Opens the endpoints' signing secrets. */
  secretBox: SecretBox;
  /** The URL policy: `{ allowLocal: env === "local" }`. */
  policy: UrlPolicy;
  now?: () => Date;
  /** The HTTP sender (tests); defaults to `send` from webhooks.ts. */
  send?: Sender;
  /** DNS lookup (tests); defaults to the system resolver. */
  resolve?: Resolver;
  /** Most deliveries claimed per call. Default 50. */
  batch?: number;
  /** Most deliveries in flight to one endpoint per call. Default 2. */
  concurrencyPerEndpoint?: number;
  /** How long a claim holds before another worker may retry it. Default 2 minutes. */
  leaseMs?: number;
  /** Only this organisation's endpoints (tests, or a per-tenant worker). */
  organisationId?: string;
  /** Told when an attempt could not be written to the delivery log (the delivery goes on). */
  onLogError?: (err: unknown) => void;
}

/** What one HTTP attempt came to, as the delivery log records it. */
export type AttemptOutcome = "delivered" | "failed";

export interface DeliverRun {
  claimed: number;
  succeeded: number;
  /** Failed this attempt, scheduled again. */
  retrying: number;
  /** Failed for good: past the 24-hour window. */
  failed: number;
  cancelled: number;
}

type Claimed = {
  id: string;
  eventId: string;
  endpointId: string;
  attempts: number;
  replayOf: string | null;
  createdAt: Date;
};

const MAX_ERROR_LENGTH = 500;

/** Send the deliveries that are due. Never throws for a single delivery's failure. */
export async function deliverDue(db: PrismaClient, o: DeliverOptions): Promise<DeliverRun> {
  const now = o.now ?? (() => new Date());
  const batch = o.batch ?? 50;
  const perEndpoint = o.concurrencyPerEndpoint ?? 2;
  const leaseMs = o.leaseMs ?? 2 * 60_000;
  // `send` gives up at DELIVERY_TIMEOUT_MS whatever the receiver does, so the batch's sends end
  // inside the lease and no other worker can claim (and send again) a delivery still in flight.
  if (leaseMs <= DELIVERY_TIMEOUT_MS) {
    throw new Error(`leaseMs must be longer than the ${DELIVERY_TIMEOUT_MS} ms send timeout`);
  }
  const sender = o.send ?? httpSend;
  const run: DeliverRun = { claimed: 0, succeeded: 0, retrying: 0, failed: 0, cancelled: 0 };

  const at = now();
  const leaseUntil = new Date(at.getTime() + leaseMs);
  const org = o.organisationId ?? null;
  const claimed = await db.$queryRaw<Claimed[]>`
    WITH ranked AS (
      SELECT d.id, d.next_attempt_at,
             row_number() OVER (PARTITION BY d.endpoint_id ORDER BY d.next_attempt_at, d.id) AS rn
      FROM webhook_delivery d
      JOIN webhook_endpoint e ON e.id = d.endpoint_id
      WHERE d.status = 'pending'
        AND d.next_attempt_at <= ${at}::timestamptz
        AND (${org}::uuid IS NULL OR e.organisation_id = ${org}::uuid)
    ), due AS (
      SELECT id FROM ranked WHERE rn <= ${perEndpoint}::int
      ORDER BY next_attempt_at, id
      LIMIT ${batch}::int
    ), locked AS (
      SELECT d.id FROM webhook_delivery d
      WHERE d.id IN (SELECT id FROM due)
        AND d.status = 'pending'
        AND d.next_attempt_at <= ${at}::timestamptz
      FOR UPDATE SKIP LOCKED
    )
    UPDATE webhook_delivery w
    SET attempts = w.attempts + 1,
        next_attempt_at = ${leaseUntil}::timestamptz,
        updated_at = ${at}::timestamptz
    FROM locked
    WHERE w.id = locked.id
    RETURNING w.id, w.event_id AS "eventId", w.endpoint_id AS "endpointId", w.attempts,
              w.replay_of AS "replayOf", w.created_at AS "createdAt"`;
  run.claimed = claimed.length;
  if (claimed.length === 0) return run;

  // Deliveries whose endpoint was deleted from under them are cancelled by the code below.
  const [endpoints, events] = await Promise.all([
    db.webhookEndpoint.findMany({
      where: { id: { in: [...new Set(claimed.map((c) => c.endpointId))] } },
    }),
    db.event.findMany({ where: { id: { in: [...new Set(claimed.map((c) => c.eventId))] } } }),
  ]);
  const endpointById = new Map(endpoints.map((e) => [e.id, e]));
  const eventById = new Map(events.map((e) => [e.id, e]));

  /** Write the attempt's result, only if this claim still holds (false: a newer one does). */
  const finish = async (c: Claimed, data: Record<string, unknown>) =>
    (
      await db.webhookDelivery.updateMany({
        where: { id: c.id, status: "pending", attempts: c.attempts },
        data: { ...data, updatedAt: now() },
      })
    ).count === 1;

  await Promise.all(
    claimed.map(async (c) => {
      const endpoint = endpointById.get(c.endpointId);
      const event = eventById.get(c.eventId);
      if (!endpoint || !endpoint.enabled || !event) {
        const wrote = await finish(c, {
          status: "cancelled",
          nextAttemptAt: at,
          lastError: !event ? "The event no longer exists." : "The endpoint is disabled.",
        });
        if (wrote) run.cancelled++;
        return;
      }

      let result: SendResult;
      const startedAt = now();
      try {
        const sendAt = startedAt;
        const secrets = [o.secretBox.open(endpoint.secretCipher)];
        if (
          endpoint.previousSecretCipher &&
          endpoint.previousExpiresAt &&
          endpoint.previousExpiresAt.getTime() > sendAt.getTime()
        ) {
          secrets.push(o.secretBox.open(endpoint.previousSecretCipher));
        }
        const body = JSON.stringify(eventView(event));
        result = await sender(endpoint.url, body, sign(secrets, body, sendAt), o.policy, o.resolve);
      } catch (e) {
        // A secret that will not open (wrong CERTA_ENCRYPTION_KEY): retried like a failed send.
        result = { ok: false, status: null, error: e instanceof Error ? e.message : String(e) };
      }

      const done = now();
      const attemptError = result.ok
        ? null
        : (result.error ?? `HTTP ${result.status}`).slice(0, MAX_ERROR_LENGTH);
      await db.webhookDeliveryAttempt
        .create({
          data: {
            deliveryId: c.id,
            attempt: c.attempts,
            outcome: (result.ok ? "delivered" : "failed") satisfies AttemptOutcome,
            httpStatus: result.status,
            error: attemptError,
            startedAt,
            finishedAt: done,
            durationMs: Math.max(0, done.getTime() - startedAt.getTime()),
          },
        })
        .catch((err: unknown) => o.onLogError?.(err));
      if (result.ok) {
        const wrote = await finish(c, {
          status: "succeeded",
          nextAttemptAt: done,
          lastStatusCode: result.status,
          lastError: null,
        });
        if (wrote) run.succeeded++;
        return;
      }
      const lastError = (result.error ?? `HTTP ${result.status}`).slice(0, MAX_ERROR_LENGTH);
      const windowStart = c.replayOf ? c.createdAt : event.createdAt;
      const next = new Date(done.getTime() + backoffMs(c.attempts));
      if (next.getTime() - windowStart.getTime() > RETRY_WINDOW_MS) {
        const wrote = await finish(c, {
          status: "failed",
          nextAttemptAt: done,
          lastStatusCode: result.status,
          lastError,
        });
        if (wrote) run.failed++;
      } else {
        const wrote = await finish(c, {
          nextAttemptAt: next,
          lastStatusCode: result.status,
          lastError,
        });
        if (wrote) run.retrying++;
      }
    }),
  );
  return run;
}
