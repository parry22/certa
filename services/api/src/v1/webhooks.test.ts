import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { loadSpec, specValidator } from "@certa/api-spec";
import {
  EVENT_TYPES,
  LOCAL_ENCRYPTION_KEY,
  SecretBox,
  customerView,
  drawdownData,
  emit,
  eventView,
  lockData,
  quoteData,
  sign,
  type EventType,
} from "@certa/platform";
import { runView } from "../hedge-rules/views.js";
import { conforms, harness, type Harness } from "./testing.js";
import { urlPolicyFor } from "./webhooks.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

describe("webhook URL policy", () => {
  it("allows http and loopback receivers on local only", () => {
    expect(urlPolicyFor("local")).toEqual({ allowLocal: true });
    for (const env of ["sandbox", "staging", "production"]) {
      expect(urlPolicyFor(env)).toEqual({ allowLocal: false });
    }
  });
});

describe("webhooks in the spec", () => {
  const spec = loadSpec();
  const v = specValidator(spec);
  const T = new Date("2026-12-03T10:00:00.000Z");
  const A = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";
  const dec = (s: string) => ({ toFixed: () => s });
  const quote = {
    id: randomUUID(),
    mode: "test",
    pair: "USDC/EURC",
    side: "sell_base",
    customerId: randomUUID(),
    customer: A,
    receiver: A,
    usdcNotional: dec("1000000"),
    deliverAmount: dec("1000000"),
    receiveAmount: dec("918000"),
    rate: dec("918000000000000000"),
    fee: dec("100"),
    partnerMarkup: dec("0"),
    deposit: dec("50000"),
    maturity: T,
    expiry: T,
    createdAt: T,
    digest: `0x${"ab".repeat(32)}`,
    signature: `0x${"cd".repeat(65)}`,
    nonce: dec("1"),
  };
  const apiLock = (reference: string | null) => ({
    id: randomUUID(),
    mode: "test",
    status: "active",
    quoteId: quote.id,
    customerId: quote.customerId,
    reference,
    createdAt: T,
  });
  const mirror = {
    chainId: 5042002,
    onchainId: dec("7"),
    maturity: T,
    openedAt: T,
    closedAt: null,
    createTx: `0x${"ef".repeat(32)}`,
    closeTx: null,
  };
  const customer = {
    id: quote.customerId,
    organisationId: randomUUID(),
    mode: "test",
    externalId: null,
    name: "Acme",
    country: "DE",
    wallets: [A],
    managedWallet: null,
    kybStatus: "approved",
    createdAt: T,
  };
  /** A hedge rule's run, as the keeper's hedge-rules job records it. */
  const run = (outcome: string) =>
    runView(
      {
        id: randomUUID(),
        ruleId: randomUUID(),
        mode: "test",
        slotAt: T,
        scheduledAt: T,
        firedAt: T,
        finishedAt: T,
        trigger: "schedule",
        outcome,
        attempts: 1,
        targetAmount: dec("700000"),
        usdcNotional: outcome === "ok" ? dec("762000") : null,
        capped: false,
        quoteId: outcome === "ok" ? quote.id : null,
        lockId: outcome === "ok" ? randomUUID() : null,
        errorCode: outcome === "ok" ? null : "LIMIT_EXCEEDED",
        reason: outcome === "ok" ? null : "Over the limit.",
        createdAt: T,
      } as never,
      {
        customerId: quote.customerId,
        pair: "USDC/EURC",
        side: "sell_base",
        amountCurrency: "EURC",
      },
    );
  /** The object each event type carries, as the keeper, indexer and KYB job build it. */
  const dataOf = (type: EventType): Record<string, unknown> =>
    type === "hedge_rule.failed"
      ? run("refused")
      : type.startsWith("hedge_rule.")
        ? run("ok")
        : type === "quote.expired"
          ? quoteData(quote as never, "expired", A)
          : type === "customer.kyb_updated"
            ? customerView(customer)
            : type === "lock.drawdown"
              ? {
                  ...lockData(apiLock(null), quote, mirror, 1),
                  drawdown: drawdownData({
                    id: randomUUID(),
                    seq: 1,
                    usdcAmount: { toFixed: () => "250000000" },
                    deliverAmount: { toFixed: () => "250000000" },
                    receiveAmount: { toFixed: () => "229500000" },
                    depositReleased: { toFixed: () => "12500000" },
                    txHash: `0x${"ab".repeat(32)}`,
                    at: T,
                  }),
                }
              : lockData(
                  apiLock(type === "lock.created" ? "Payroll Jan 2027" : null),
                  quote,
                  mirror,
                  1,
                );

  it("has one webhook per event type the code emits", () => {
    expect(Object.keys(spec.webhooks as object).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it("describes the body the delivery worker signs and sends, for every event type", () => {
    for (const type of EVENT_TYPES) {
      const body = eventView({
        id: randomUUID(),
        organisationId: customer.organisationId,
        mode: "test",
        type,
        data: dataOf(type),
        createdAt: T,
      } as never);
      expect(v.webhook(type, JSON.parse(JSON.stringify(body))), type).toEqual([]);
    }
  });

  it("documents the WeaveOS-Signature header the worker sends", () => {
    const param = (
      spec.components as { parameters: Record<string, { schema: { pattern: string } }> }
    ).parameters.WeaveOSSignature!;
    const header = sign(["whsec_a", "whsec_b"], "{}", T);
    expect(header).toMatch(new RegExp(param.schema.pattern));
    expect(sign(["whsec_a"], "{}", T)).toMatch(new RegExp(param.schema.pattern));
  });
});

describe.skipIf(!url)("/v1 webhooks and events", { timeout: 30_000 }, () => {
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
    // Leave nothing for a local worker to send.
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

  const hook = (events: EventType[] = ["lock.created"], extra: object = {}) => ({
    url: `http://127.0.0.1:9/hooks/${randomUUID()}`,
    events,
    ...extra,
  });
  const create = async (body = hook(), auth = p.auth) => {
    const res = await h.post("/v1/webhooks", body, auth);
    expect(res.statusCode).toBe(201);
    return conforms("createWebhook", res);
  };
  const event = (orgId: string, type: EventType = "lock.created") =>
    emit(
      h.db,
      { organisationId: orgId, mode: "test", type, data: { id: randomUUID() } },
      h.clock.now(),
    );
  const del = (id: string, auth = p.auth) =>
    h.app.inject({ method: "DELETE", url: `/v1/webhooks/${id}`, headers: auth });

  it("registers an endpoint, returning the secret once and sealing it at rest", async () => {
    const body = hook(["lock.created", "lock.settled"], { description: "  Main  " });
    const key = randomUUID();
    const res = await h.post("/v1/webhooks", body, { ...p.auth, "idempotency-key": key });
    expect(res.statusCode).toBe(201);
    const w = conforms("createWebhook", res);
    expect(w).toMatchObject({
      mode: "test",
      url: body.url,
      events: ["lock.created", "lock.settled"],
      description: "Main",
      enabled: true,
    });
    expect(w.secret).toMatch(/^whsec_[A-Za-z0-9]{40}$/);

    const row = await h.db.webhookEndpoint.findUniqueOrThrow({ where: { id: w.id } });
    expect(row.organisationId).toBe(p.orgId);
    expect(row.secretCipher).not.toContain(w.secret.slice(6));
    expect(box.open(row.secretCipher)).toBe(w.secret);
    const log = await h.db.auditLog.findFirstOrThrow({
      where: { target: `webhook_endpoint:${w.id}`, action: "webhook.created" },
    });
    expect(JSON.stringify(log)).not.toContain(w.secret);

    // The idempotent replay is the same endpoint, without the secret.
    const again = await h.post("/v1/webhooks", body, { ...p.auth, "idempotency-key": key });
    expect(again.statusCode).toBe(201);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    const replayed = conforms("createWebhook", again);
    expect(replayed).not.toHaveProperty("secret");
    expect({ ...replayed, secret: w.secret }).toEqual(w);
    expect(await h.db.webhookEndpoint.count({ where: { url: body.url } })).toBe(1);
  });

  it("refuses URLs outside the policy and malformed requests", async () => {
    for (const [u, msg] of [
      ["ftp://example.com/x", /https/],
      ["https://user:pw@example.com/x", /credentials/],
    ] as const) {
      const res = await h.post("/v1/webhooks", hook(["lock.created"], { url: u }), p.auth);
      expect(res.statusCode, u).toBe(400);
      const e = conforms("createWebhook", res);
      expect(e).toMatchObject({ code: "INVALID_REQUEST", field: "url" });
      expect(e.message).toMatch(msg);
    }
    const bad = await h.post("/v1/webhooks", { url: "https://example.com", events: [] }, p.auth);
    expect(bad.statusCode).toBe(400);
    conforms("createWebhook", bad);
    const unknownType = await h.post(
      "/v1/webhooks",
      { url: "https://example.com", events: ["lock.exploded"] },
      p.auth,
    );
    expect(unknownType.statusCode).toBe(400);
    conforms("createWebhook", unknownType);
  });

  it("needs the admin scope to manage endpoints, read for events", async () => {
    const k = await h.post(
      "/v1/api-keys",
      { name: "reader", scopes: ["read"] },
      { cookie: p.cookie, "weaveos-organisation": p.orgId },
    );
    const reader = { authorization: `Bearer ${k.json().secret as string}` };
    const res = await h.post("/v1/webhooks", hook(), reader);
    expect(res.statusCode).toBe(403);
    conforms("createWebhook", res);
    expect(conforms("listWebhooks", await h.get("/v1/webhooks", reader))).toMatchObject({
      code: "FORBIDDEN",
    });
    const events = await h.get("/v1/events", reader);
    expect(events.statusCode).toBe(200);
    conforms("listEvents", events);
    const id = await event(p.orgId);
    const replay = await h.post(`/v1/events/${id}/replay`, undefined, reader);
    expect(replay.statusCode).toBe(403);
    conforms("replayEvent", replay);
  });

  it("lists, rotates and deletes endpoints", async () => {
    const w = await create();
    const list = await h.get("/v1/webhooks", p.auth);
    expect(list.statusCode).toBe(200);
    const { data } = conforms("listWebhooks", list);
    expect(data.map((x: { id: string }) => x.id)).toContain(w.id);
    expect(data.every((x: object) => !("secret" in x))).toBe(true);

    // Rotate: a new secret, once; the old one keeps signing for 24 hours.
    const key = randomUUID();
    const rot = await h.post(`/v1/webhooks/${w.id}/rotate-secret`, undefined, {
      ...p.auth,
      "idempotency-key": key,
    });
    expect(rot.statusCode).toBe(200);
    const rotated = conforms("rotateWebhookSecret", rot);
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(rotated.secret).not.toBe(w.secret);
    const row = await h.db.webhookEndpoint.findUniqueOrThrow({ where: { id: w.id } });
    expect(box.open(row.secretCipher)).toBe(rotated.secret);
    expect(box.open(row.previousSecretCipher!)).toBe(w.secret);
    expect(row.previousExpiresAt!.getTime()).toBe(h.clock.now().getTime() + 24 * 3_600_000);
    const replay = await h.post(`/v1/webhooks/${w.id}/rotate-secret`, undefined, {
      ...p.auth,
      "idempotency-key": key,
    });
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(conforms("rotateWebhookSecret", replay)).not.toHaveProperty("secret");
    // The replay rotated nothing.
    const same = await h.db.webhookEndpoint.findUniqueOrThrow({ where: { id: w.id } });
    expect(same.secretCipher).toBe(row.secretCipher);

    // Delete: disabled, still listed, and its pending deliveries stop.
    const eventId = await event(p.orgId);
    expect(await h.db.webhookDelivery.count({ where: { eventId, endpointId: w.id } })).toBe(1);
    const d = await del(w.id);
    expect(d.statusCode).toBe(200);
    expect(conforms("deleteWebhook", d)).toMatchObject({ id: w.id, enabled: false });
    const delivery = await h.db.webhookDelivery.findFirstOrThrow({
      where: { eventId, endpointId: w.id },
    });
    expect(delivery.status).toBe("cancelled");
    const twice = await del(w.id);
    expect(twice.statusCode).toBe(200);
    conforms("deleteWebhook", twice);
    // A disabled endpoint gets no new deliveries and cannot be rotated.
    const later = await event(p.orgId);
    expect(await h.db.webhookDelivery.count({ where: { eventId: later, endpointId: w.id } })).toBe(
      0,
    );
    const rot2 = await h.post(`/v1/webhooks/${w.id}/rotate-secret`, undefined, p.auth);
    expect(rot2.statusCode).toBe(409);
    expect(conforms("rotateWebhookSecret", rot2).code).toBe("WRONG_STATE");
  });

  it("answers 404 for another organisation's endpoints and events", async () => {
    const theirs = await create(hook(), other.auth);
    const theirEvent = await event(other.orgId);

    const list = conforms("listWebhooks", await h.get("/v1/webhooks", p.auth));
    expect(list.data.map((x: { id: string }) => x.id)).not.toContain(theirs.id);
    const d = await del(theirs.id);
    expect(d.statusCode).toBe(404);
    conforms("deleteWebhook", d);
    const rot = await h.post(`/v1/webhooks/${theirs.id}/rotate-secret`, undefined, p.auth);
    expect(rot.statusCode).toBe(404);
    conforms("rotateWebhookSecret", rot);
    const got = await h.get(`/v1/events/${theirEvent}`, p.auth);
    expect(got.statusCode).toBe(404);
    conforms("getEvent", got);
    const replay = await h.post(`/v1/events/${theirEvent}/replay`, undefined, p.auth);
    expect(replay.statusCode).toBe(404);
    conforms("replayEvent", replay);
    const cursor = await h.get(`/v1/events?startingAfter=${theirEvent}`, p.auth);
    expect(cursor.statusCode).toBe(400);
    conforms("listEvents", cursor);
    // Still enabled for its owner.
    expect(
      (await h.db.webhookEndpoint.findUniqueOrThrow({ where: { id: theirs.id } })).enabled,
    ).toBe(true);
  });

  it("pages the event log newest first, filtered by type", async () => {
    const fresh = await h.partner();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(await event(fresh.orgId, i % 2 ? "lock.settled" : "lock.created"));
      h.clock.advance(1_000);
    }
    const newestFirst = [...ids].reverse();

    const first = await h.get("/v1/events?limit=2", fresh.auth);
    expect(first.statusCode).toBe(200);
    const p1 = conforms("listEvents", first);
    expect(p1.data.map((e: { id: string }) => e.id)).toEqual(newestFirst.slice(0, 2));
    expect(p1).toMatchObject({ hasMore: true, nextCursor: newestFirst[1] });
    const p2 = conforms(
      "listEvents",
      await h.get(`/v1/events?limit=2&startingAfter=${p1.nextCursor}`, fresh.auth),
    );
    expect(p2.data.map((e: { id: string }) => e.id)).toEqual(newestFirst.slice(2, 4));
    const p3 = conforms(
      "listEvents",
      await h.get(`/v1/events?limit=2&startingAfter=${p2.nextCursor}`, fresh.auth),
    );
    expect(p3.data.map((e: { id: string }) => e.id)).toEqual(newestFirst.slice(4));
    expect(p3).toMatchObject({ hasMore: false, nextCursor: null });

    const settled = conforms("listEvents", await h.get("/v1/events?type=lock.settled", fresh.auth));
    expect(settled.data.map((e: { id: string }) => e.id)).toEqual([ids[3], ids[1]]);

    const one = await h.get(`/v1/events/${ids[0]}`, fresh.auth);
    expect(one.statusCode).toBe(200);
    expect(conforms("getEvent", one)).toEqual(p3.data[0]);
    expect(conforms("getEvent", one)).toMatchObject({ type: "lock.created", mode: "test" });

    const missing = await h.get(`/v1/events/${randomUUID()}`, fresh.auth);
    expect(missing.statusCode).toBe(404);
    conforms("getEvent", missing);
  });

  it("replays an event as new deliveries to the endpoints that want it", async () => {
    const fresh = await h.partner();
    const a = await create(hook(["lock.created"]), fresh.auth);
    const b = await create(hook(["lock.created", "lock.settled"]), fresh.auth);
    await create(hook(["lock.settled"]), fresh.auth);
    const eventId = await event(fresh.orgId);
    expect(await h.db.webhookDelivery.count({ where: { eventId } })).toBe(2);

    const key = randomUUID();
    const res = await h.post(`/v1/events/${eventId}/replay`, undefined, {
      ...fresh.auth,
      "idempotency-key": key,
    });
    expect(res.statusCode).toBe(202);
    expect(conforms("replayEvent", res)).toEqual({ eventId, deliveries: 2 });
    const replays = await h.db.webhookDelivery.findMany({
      where: { eventId, replayOf: { not: null } },
    });
    expect(replays.map((r) => r.endpointId).sort()).toEqual([a.id, b.id].sort());
    expect(replays.every((r) => r.status === "pending" && r.replayOf === eventId)).toBe(true);

    // The same Idempotency-Key replays the answer, not the deliveries.
    const again = await h.post(`/v1/events/${eventId}/replay`, undefined, {
      ...fresh.auth,
      "idempotency-key": key,
    });
    expect(conforms("replayEvent", again)).toEqual({ eventId, deliveries: 2 });
    expect(await h.db.webhookDelivery.count({ where: { eventId } })).toBe(4);

    // A disabled endpoint is left out.
    await del(a.id, fresh.auth);
    const res2 = await h.post(`/v1/events/${eventId}/replay`, undefined, fresh.auth);
    expect(conforms("replayEvent", res2)).toEqual({ eventId, deliveries: 1 });
  });
});
