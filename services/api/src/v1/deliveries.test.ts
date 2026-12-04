import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import {
  LOCAL_ENCRYPTION_KEY,
  SecretBox,
  deliverDue,
  emit,
  type EventType,
  type SendResult,
} from "@certa/platform";
import { conforms, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("/v1 webhook delivery log", { timeout: 30_000 }, () => {
  let h: Harness;
  let p: Awaited<ReturnType<Harness["partner"]>>;
  let other: Awaited<ReturnType<Harness["partner"]>>;
  const box = new SecretBox(LOCAL_ENCRYPTION_KEY);

  beforeAll(async () => {
    h = harness({ quoting: false });
    p = await h.partner();
    other = await h.partner();
  });
  afterAll(async () => {
    const eps = await h.db.webhookEndpoint.findMany({
      where: { organisationId: { in: [p.orgId, other.orgId] } },
    });
    await h.db.webhookDelivery.updateMany({
      where: { endpointId: { in: eps.map((e) => e.id) }, status: "pending" },
      data: { status: "cancelled" },
    });
    await h.db.webhookEndpoint.updateMany({
      where: { id: { in: eps.map((e) => e.id) } },
      data: { enabled: false },
    });
    await h.close();
  });

  const endpoint = async (auth = p.auth, events: EventType[] = ["lock.created"]) => {
    const res = await h.post(
      "/v1/webhooks",
      { url: `http://127.0.0.1:9/hooks/${randomUUID()}`, events },
      auth,
    );
    expect(res.statusCode).toBe(201);
    return conforms("createWebhook", res) as { id: string };
  };
  const event = (orgId: string, type: EventType = "lock.created") =>
    emit(
      h.db,
      { organisationId: orgId, mode: "test", type, data: { id: randomUUID() } },
      h.clock.now(),
    );
  /** One pass of the delivery worker for an organisation, with scripted answers. */
  const deliver = async (orgId: string, answers: SendResult[], at: Date) => {
    await deliverDue(h.db, {
      secretBox: box,
      policy: { allowLocal: true },
      organisationId: orgId,
      now: () => at,
      send: async () => answers.shift() ?? { ok: true, status: 200, error: null },
    });
  };

  it("lists an endpoint's deliveries with every attempt, and an event's deliveries", async () => {
    const fresh = await h.partner();
    const ep = await endpoint(fresh.auth);
    const eventId = await event(fresh.orgId);
    const t0 = new Date(Date.now() + 1_000);
    await deliver(fresh.orgId, [{ ok: false, status: 503, error: null }], t0);
    await deliver(
      fresh.orgId,
      [{ ok: true, status: 204, error: null }],
      new Date(t0.getTime() + 3_600_000),
    );

    const res = await h.get(`/v1/webhooks/${ep.id}/deliveries`, fresh.auth);
    expect(res.statusCode).toBe(200);
    const page = conforms("listWebhookDeliveries", res);
    expect(page).toMatchObject({ hasMore: false, nextCursor: null });
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({
      eventId,
      eventType: "lock.created",
      endpointId: ep.id,
      status: "succeeded",
      attempts: 2,
      lastStatusCode: 204,
      replayOf: null,
    });
    expect(
      page.data[0].log.map((a: { attempt: number; outcome: string; httpStatus: number | null }) => [
        a.attempt,
        a.outcome,
        a.httpStatus,
      ]),
    ).toEqual([
      [1, "failed", 503],
      [2, "delivered", 204],
    ]);

    const byEvent = await h.get(`/v1/events/${eventId}/deliveries`, fresh.auth);
    expect(byEvent.statusCode).toBe(200);
    expect(conforms("listEventDeliveries", byEvent).data).toEqual(page.data);

    const failed = conforms(
      "listWebhookDeliveries",
      await h.get(`/v1/webhooks/${ep.id}/deliveries?status=failed`, fresh.auth),
    );
    expect(failed.data).toEqual([]);
  });

  it("pages deliveries newest first; a pending one has an empty log", async () => {
    const fresh = await h.partner();
    const ep = await endpoint(fresh.auth);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push(await event(fresh.orgId));
      await new Promise((r) => setTimeout(r, 5));
    }
    const first = conforms(
      "listWebhookDeliveries",
      await h.get(`/v1/webhooks/${ep.id}/deliveries?limit=2`, fresh.auth),
    );
    expect(first.data.map((d: { eventId: string }) => d.eventId)).toEqual([ids[2], ids[1]]);
    expect(first.data[0]).toMatchObject({ status: "pending", attempts: 0, log: [] });
    const second = conforms(
      "listWebhookDeliveries",
      await h.get(
        `/v1/webhooks/${ep.id}/deliveries?limit=2&startingAfter=${first.nextCursor}`,
        fresh.auth,
      ),
    );
    expect(second.data.map((d: { eventId: string }) => d.eventId)).toEqual([ids[0]]);
    expect(second.hasMore).toBe(false);
  });

  it("answers 404 for another organisation's endpoint or event", async () => {
    const theirs = await endpoint(other.auth);
    const theirEvent = await event(other.orgId);
    const a = await h.get(`/v1/webhooks/${theirs.id}/deliveries`, p.auth);
    expect(a.statusCode).toBe(404);
    conforms("listWebhookDeliveries", a);
    const b = await h.get(`/v1/events/${theirEvent}/deliveries`, p.auth);
    expect(b.statusCode).toBe(404);
    conforms("listEventDeliveries", b);
  });

  it("needs admin for an endpoint's log and read for an event's", async () => {
    const k = await h.post(
      "/v1/api-keys",
      { name: "reader", scopes: ["read"] },
      { cookie: p.cookie, "weaveos-organisation": p.orgId },
    );
    const reader = { authorization: `Bearer ${k.json().secret as string}` };
    const ep = await endpoint();
    const id = await event(p.orgId);
    const a = await h.get(`/v1/webhooks/${ep.id}/deliveries`, reader);
    expect(a.statusCode).toBe(403);
    conforms("listWebhookDeliveries", a);
    const b = await h.get(`/v1/events/${id}/deliveries`, reader);
    expect(b.statusCode).toBe(200);
    expect(conforms("listEventDeliveries", b).data).toHaveLength(1);
  });
});
