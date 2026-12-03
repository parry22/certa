/**
 * Webhook endpoints and the public event log on /v1 (decision P9).
 *
 * Endpoints belong to an organisation and a mode; another organisation's ids answer 404.
 * Managing endpoints and replaying events need the `admin` scope; reading events needs `read`.
 *
 * Secrets: `whsec_…`, sealed with the SecretBox at rest, returned once (create and rotate) and
 * never stored in an idempotent replay, the audit log or the logs. After a rotation the old
 * secret keeps signing alongside the new one for 24 hours.
 *
 * URL policy, by environment:
 *   - `local`: http and https; loopback and private addresses allowed, so a receiver on
 *     localhost works in tests and with curl.
 *   - everywhere else: https only; no credentials in the URL; no IP literal that is private,
 *     loopback or link-local, and no `localhost` name. Host names are resolved and every
 *     address checked again at each send (the worker in @certa/platform, delivery.ts).
 *
 * Deleting an endpoint disables it (it stays listed, `enabled: false`) and cancels its
 * pending deliveries.
 */
import {
  UnsafeUrl,
  audit,
  checkUrlShape,
  eventView,
  newWebhookSecret,
  queueDeliveries,
  urlPolicyFor,
  type Db,
  type EventType,
  type Principal,
  type SecretBox,
  type UrlPolicy,
} from "@certa/platform";
import { ApiError, notFound, wrongState } from "./errors.js";

export { urlPolicyFor };
import { page, pageArgs, type PageQuery } from "./pagination.js";
import type { V1Router } from "./router.js";

export interface WebhookDeps {
  env: string;
  /** Seals webhook signing secrets at rest. */
  secretBox: SecretBox;
}

/** How long the secret before a rotation keeps signing. */
export const ROTATION_OVERLAP_MS = 24 * 3_600_000;

/** Local development only may register http and loopback receivers. */

type EndpointRow = {
  id: string;
  mode: string;
  url: string;
  events: string[];
  description: string | null;
  enabled: boolean;
  createdAt: Date;
};

const webhookView = (w: EndpointRow) => ({
  id: w.id,
  mode: w.mode,
  url: w.url,
  events: w.events,
  description: w.description,
  enabled: w.enabled,
  createdAt: w.createdAt.toISOString(),
});

interface WebhookBody {
  url: string;
  events: EventType[];
  description?: string;
}

function checkUrl(raw: string, policy: UrlPolicy): string {
  try {
    const u = checkUrlShape(raw, policy);
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    if (!policy.allowLocal && (host === "localhost" || host.endsWith(".localhost"))) {
      throw new UnsafeUrl("Webhook URLs must point at a public address.");
    }
    return raw;
  } catch (e) {
    if (e instanceof UnsafeUrl) throw new ApiError(400, "INVALID_REQUEST", e.message, "url");
    throw e;
  }
}

const mine = (p: Principal) => ({ organisationId: p.organisationId, mode: p.mode });

async function findEndpoint(db: Db, p: Principal, id: string) {
  const row = await db.webhookEndpoint.findFirst({ where: { id, ...mine(p) } });
  if (!row) throw notFound("webhook endpoint");
  return row;
}

export function registerWebhooks(r: V1Router, d: WebhookDeps): void {
  const policy = urlPolicyFor(d.env);

  r.op<WebhookBody>("createWebhook", { kind: "principal", scope: "admin" }, async (c) => {
    const p = c.principal;
    const url = checkUrl(c.body.url, policy);
    const secret = newWebhookSecret();
    const row = await c.db.webhookEndpoint.create({
      data: {
        ...mine(p),
        url,
        events: c.body.events,
        description: c.body.description?.trim() || null,
        secretCipher: d.secretBox.seal(secret),
      },
    });
    await audit(c.db, p, "webhook.created", `webhook_endpoint:${row.id}`, {
      after: { url: row.url, events: row.events, description: row.description },
    });
    // The secret leaves once, here; the stored idempotent replay never holds it.
    return { status: 201, body: { ...webhookView(row), secret }, replayBody: webhookView(row) };
  });

  r.op("listWebhooks", { kind: "principal", scope: "admin" }, async (c) => {
    const rows = await c.db.webhookEndpoint.findMany({
      where: mine(c.principal),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return { status: 200, body: { data: rows.map(webhookView) } };
  });

  r.op<unknown, { id: string }>(
    "deleteWebhook",
    { kind: "principal", scope: "admin" },
    async (c) => {
      const p = c.principal;
      const row = await findEndpoint(c.db, p, c.params.id);
      if (!row.enabled) return { status: 200, body: webhookView(row) };
      // Disable first: from then on the worker cancels anything it claims for this endpoint,
      // and a send in flight cannot overwrite the cancellation (its write is fenced).
      const updated = await c.db.webhookEndpoint.update({
        where: { id: row.id },
        data: { enabled: false },
      });
      const cancelled = await c.db.webhookDelivery.updateMany({
        where: { endpointId: row.id, status: "pending" },
        data: { status: "cancelled", lastError: "The endpoint was deleted." },
      });
      await audit(c.db, p, "webhook.disabled", `webhook_endpoint:${row.id}`, {
        before: { enabled: true },
        after: { enabled: false, cancelledDeliveries: cancelled.count },
      });
      return { status: 200, body: webhookView(updated) };
    },
  );

  r.op<unknown, { id: string }>(
    "rotateWebhookSecret",
    { kind: "principal", scope: "admin" },
    async (c) => {
      const p = c.principal;
      const row = await findEndpoint(c.db, p, c.params.id);
      if (!row.enabled) throw wrongState("That webhook endpoint is disabled.");
      const secret = newWebhookSecret();
      const expires = new Date(c.now.getTime() + ROTATION_OVERLAP_MS);
      // Conditional on the secret read above: of two concurrent rotations one wins, and the
      // other is told to retry rather than handing out a secret that never signs.
      const n = await c.db.webhookEndpoint.updateMany({
        where: { id: row.id, secretCipher: row.secretCipher },
        data: {
          secretCipher: d.secretBox.seal(secret),
          previousSecretCipher: row.secretCipher,
          previousExpiresAt: expires,
        },
      });
      if (n.count !== 1) {
        throw new ApiError(409, "CONFLICT", "The secret was rotated at the same time. Retry.");
      }
      await audit(c.db, p, "webhook.secret_rotated", `webhook_endpoint:${row.id}`, {
        after: { previousExpiresAt: expires.toISOString() },
      });
      const view = webhookView(row);
      return { status: 200, body: { ...view, secret }, replayBody: view };
    },
  );

  r.op<unknown, Record<string, string>, PageQuery & { type?: EventType }>(
    "listEvents",
    { kind: "principal", scope: "read" },
    async (c) => {
      const where = { ...mine(c.principal), ...(c.query.type ? { type: c.query.type } : {}) };
      const args = await pageArgs(c.query, (id) =>
        c.db.event.findFirst({ where: { id, ...where }, select: { id: true, createdAt: true } }),
      );
      const rows = await c.db.event.findMany({
        where: { AND: [where, args.where] },
        orderBy: args.orderBy,
        take: args.take,
      });
      return { status: 200, body: page(rows, c.query, eventView) };
    },
  );

  r.op<unknown, { id: string }>("getEvent", { kind: "principal", scope: "read" }, async (c) => {
    const row = await c.db.event.findFirst({ where: { id: c.params.id, ...mine(c.principal) } });
    if (!row) throw notFound("event");
    return { status: 200, body: eventView(row) };
  });

  r.op<unknown, { id: string }>("replayEvent", { kind: "principal", scope: "admin" }, async (c) => {
    const p = c.principal;
    const event = await c.db.event.findFirst({ where: { id: c.params.id, ...mine(p) } });
    if (!event) throw notFound("event");
    // A fresh delivery to every enabled endpoint that wants this type now, marked as a
    // replay of the event; each gets its own 24-hour retry window.
    const deliveries = await queueDeliveries(
      c.db,
      event.id,
      { organisationId: p.organisationId, mode: p.mode, type: event.type as EventType },
      c.now,
      event.id,
    );
    await audit(c.db, p, "event.replayed", `event:${event.id}`, { after: { deliveries } });
    return { status: 202, body: { eventId: event.id, deliveries } };
  });
}
