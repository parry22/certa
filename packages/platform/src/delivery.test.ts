import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { config } from "dotenv";
import { createDb, type PrismaClient } from "@certa/db";
import {
  LOCAL_ENCRYPTION_KEY,
  RETRY_WINDOW_MS,
  SecretBox,
  backoffMs,
  deliverDue,
  emit,
  queueDeliveries,
  randomToken,
  verify,
  type DeliverOptions,
  type EventType,
} from "./index.js";

config({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

type Received = { path: string; sig: string; body: string; json: { id: string } };

describe.skipIf(!url)("webhook delivery worker", { timeout: 30_000 }, () => {
  const db: PrismaClient = createDb(url ?? "");
  const box = new SecretBox(LOCAL_ENCRYPTION_KEY);
  let server: Server;
  let base: string;
  let received: Received[] = [];
  /** Status codes to answer, in order; then 200. */
  let script: number[] = [];
  let orgId: string;
  // Test time starts at the wall clock (deliveries' createdAt is the database's clock).
  let clock = new Date();
  const now = () => clock;
  const advance = (ms: number) => (clock = new Date(clock.getTime() + ms));

  const opts = (extra: Partial<DeliverOptions> = {}): DeliverOptions => ({
    secretBox: box,
    policy: { allowLocal: true },
    now,
    organisationId: orgId,
    ...extra,
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push({
          path: req.url ?? "",
          sig: String(req.headers["weaveos-signature"]),
          body,
          json: JSON.parse(body) as { id: string },
        });
        res.statusCode = script.shift() ?? 200;
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const o = await db.organisation.create({
      data: { name: "Delivery test", mode: "test", partnerId: `0x${randomToken(16)}` },
    });
    orgId = o.id;
  });

  /** Each test starts with no live endpoints: events are append-only and stay. */
  async function quiet() {
    const eps = await db.webhookEndpoint.findMany({ where: { organisationId: orgId } });
    await db.webhookDelivery.updateMany({
      where: { endpointId: { in: eps.map((e) => e.id) }, status: "pending" },
      data: { status: "cancelled" },
    });
    await db.webhookEndpoint.updateMany({
      where: { organisationId: orgId },
      data: { enabled: false },
    });
  }

  beforeEach(async () => {
    await quiet();
    received = [];
    script = [];
    clock = new Date();
  });

  afterAll(async () => {
    await quiet();
    server.close();
    await db.$disconnect();
  });

  async function endpoint(path: string, secret = `whsec_${randomToken(40)}`) {
    const ep = await db.webhookEndpoint.create({
      data: {
        organisationId: orgId,
        mode: "test",
        url: `${base}${path}`,
        events: ["lock.created", "lock.settled"],
        secretCipher: box.seal(secret),
      },
    });
    return { ...ep, secret };
  }

  const event = (type: EventType = "lock.created", data: Record<string, unknown> = {}) =>
    emit(
      db,
      { organisationId: orgId, mode: "test", type, data: { id: randomToken(8), ...data } },
      now(),
    );

  const deliveriesOf = (eventId: string) =>
    db.webhookDelivery.findMany({ where: { eventId }, orderBy: { createdAt: "asc" } });

  it("retries a failing receiver on the backoff schedule, then delivers, signed", async () => {
    const ep = await endpoint("/retry");
    const eventId = await event("lock.created", { amount: "100" });
    script = [500, 503];

    const first = await deliverDue(db, opts());
    expect(first).toMatchObject({ claimed: 1, retrying: 1 });
    let [d] = await deliveriesOf(eventId);
    expect(d).toMatchObject({ status: "pending", attempts: 1, lastStatusCode: 500 });
    expect(d!.lastError).toBe("HTTP 500");
    expect(d!.nextAttemptAt.getTime()).toBe(clock.getTime() + backoffMs(1));

    // Not due yet: nothing is sent.
    advance(backoffMs(1) - 1);
    expect((await deliverDue(db, opts())).claimed).toBe(0);
    advance(1);
    await deliverDue(db, opts());
    [d] = await deliveriesOf(eventId);
    expect(d).toMatchObject({ status: "pending", attempts: 2, lastStatusCode: 503 });
    expect(d!.nextAttemptAt.getTime()).toBe(clock.getTime() + backoffMs(2));

    advance(backoffMs(2));
    expect(await deliverDue(db, opts())).toMatchObject({ claimed: 1, succeeded: 1 });
    [d] = await deliveriesOf(eventId);
    expect(d).toMatchObject({ status: "succeeded", attempts: 3, lastStatusCode: 200 });
    expect(d!.lastError).toBeNull();

    expect(received).toHaveLength(3);
    const last = received[2]!;
    expect(last.json).toMatchObject({
      id: eventId,
      type: "lock.created",
      mode: "test",
      data: { amount: "100" },
    });
    expect(verify(ep.secret, last.body, last.sig, clock)).toBe(true);
    expect(verify(ep.secret, last.body + " ", last.sig, clock)).toBe(false);
    expect(verify(ep.secret, last.body, last.sig, new Date(clock.getTime() + 301_000))).toBe(false);
    // The delivery log: one row per attempt, in order, with what the receiver answered.
    const log = await db.webhookDeliveryAttempt.findMany({
      where: { deliveryId: d!.id },
      orderBy: { attempt: "asc" },
    });
    expect(log.map((a) => [a.attempt, a.outcome, a.httpStatus, a.error])).toEqual([
      [1, "failed", 500, "HTTP 500"],
      [2, "failed", 503, "HTTP 503"],
      [3, "delivered", 200, null],
    ]);
    expect(log.every((a) => a.finishedAt >= a.startedAt && a.durationMs >= 0)).toBe(true);
    // Delivered once: a later run sends nothing.
    advance(RETRY_WINDOW_MS);
    expect((await deliverDue(db, opts())).claimed).toBe(0);
  });

  it("gives up 24 hours after the event", async () => {
    await endpoint("/down");
    const start = clock.getTime();
    const eventId = await event();
    script = Array<number>(20).fill(500);
    const attemptsAt: number[] = [];
    for (let i = 0; i < 20; i++) {
      const [d] = await deliveriesOf(eventId);
      if (d!.status !== "pending") break;
      clock = new Date(Math.max(clock.getTime(), d!.nextAttemptAt.getTime()));
      attemptsAt.push(clock.getTime() - start);
      await deliverDue(db, opts());
    }
    const [d] = await deliveriesOf(eventId);
    expect(d).toMatchObject({ status: "failed", attempts: 7, lastStatusCode: 500 });
    // 0, 1 m, 6 m, 36 m, 2 h 36 m, 8 h 36 m, 20 h 36 m; the next would be past 24 hours.
    let t = 0;
    expect(attemptsAt).toEqual([0, 1, 2, 3, 4, 5, 6].map((n) => (t += n ? backoffMs(n) : 0)));
    expect(attemptsAt.at(-1)!).toBeLessThan(RETRY_WINDOW_MS);
    expect(received).toHaveLength(7);
  });

  it("delivers a replay as a new delivery of the same event", async () => {
    const ep = await endpoint("/replay");
    const eventId = await event("lock.settled");
    await deliverDue(db, opts());
    expect(received).toHaveLength(1);

    // A day later the partner replays it: the replay gets its own 24-hour window.
    advance(2 * RETRY_WINDOW_MS);
    const queued = await queueDeliveries(
      db,
      eventId,
      { organisationId: orgId, mode: "test", type: "lock.settled" },
      now(),
      eventId,
    );
    expect(queued).toBe(1);
    expect(await deliverDue(db, opts())).toMatchObject({ claimed: 1, succeeded: 1 });
    expect(received).toHaveLength(2);
    expect(received[1]!.body).toBe(received[0]!.body);
    expect(verify(ep.secret, received[1]!.body, received[1]!.sig, clock)).toBe(true);
    const ds = await deliveriesOf(eventId);
    expect(ds.map((d) => [d.status, d.replayOf])).toEqual([
      ["succeeded", null],
      ["succeeded", eventId],
    ]);
  });

  it("signs with the new secret after a rotation, and the old one only for 24 hours", async () => {
    const ep = await endpoint("/rotated", "whsec_old0000000000000000000000000000000000");
    const fresh = `whsec_${randomToken(40)}`;
    await db.webhookEndpoint.update({
      where: { id: ep.id },
      data: {
        secretCipher: box.seal(fresh),
        previousSecretCipher: ep.secretCipher,
        previousExpiresAt: new Date(clock.getTime() + 24 * 3_600_000),
      },
    });
    await event();
    await deliverDue(db, opts());
    const a = received[0]!;
    expect(verify(fresh, a.body, a.sig, clock)).toBe(true);
    expect(verify(ep.secret, a.body, a.sig, clock)).toBe(true);
    expect(a.sig.split(",").filter((p) => p.startsWith("v1="))).toHaveLength(2);

    advance(24 * 3_600_000);
    await event();
    await deliverDue(db, opts());
    const b = received[1]!;
    expect(verify(fresh, b.body, b.sig, clock)).toBe(true);
    expect(verify(ep.secret, b.body, b.sig, clock)).toBe(false);
    expect(b.sig.split(",").filter((p) => p.startsWith("v1="))).toHaveLength(1);
  });

  it("cancels deliveries to a disabled endpoint without sending", async () => {
    const ep = await endpoint("/disabled");
    const eventId = await event();
    await db.webhookEndpoint.update({ where: { id: ep.id }, data: { enabled: false } });
    expect(await deliverDue(db, opts())).toMatchObject({ claimed: 1, cancelled: 1 });
    expect(received).toHaveLength(0);
    expect((await deliveriesOf(eventId))[0]).toMatchObject({
      status: "cancelled",
      lastError: "The endpoint is disabled.",
    });
  });

  it("records an unreachable receiver as an error and retries it", async () => {
    const ep = await db.webhookEndpoint.create({
      data: {
        organisationId: orgId,
        mode: "test",
        url: "https://hooks.example.com/x",
        events: ["deposit.low"],
        secretCipher: box.seal(`whsec_${randomToken(40)}`),
      },
    });
    const eventId = await event("deposit.low");
    // The name resolves to a private address: refused before connecting, outside local.
    const run = await deliverDue(
      db,
      opts({ policy: { allowLocal: false }, resolve: async () => ["10.0.0.5"] }),
    );
    expect(run).toMatchObject({ claimed: 1, retrying: 1 });
    expect((await deliveriesOf(eventId))[0]).toMatchObject({
      endpointId: ep.id,
      status: "pending",
      lastStatusCode: null,
      lastError: "hooks.example.com resolves to a private address.",
    });
  });

  it("runs across every organisation when not scoped (the keeper's call)", async () => {
    // At the epoch nothing anyone queued is due, so this touches no rows.
    const run = await deliverDue(db, {
      secretBox: box,
      policy: { allowLocal: false },
      now: () => new Date(0),
    });
    expect(run).toEqual({ claimed: 0, succeeded: 0, retrying: 0, failed: 0, cancelled: 0 });
  });

  it("never sends one delivery twice from concurrent workers", async () => {
    for (let i = 0; i < 4; i++) await endpoint(`/many?ep=${i}`);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await event());
    // 4 endpoints × 6 events.
    const total = 24;
    const o = opts({ concurrencyPerEndpoint: 3, batch: 10 });
    let claimed = 0;
    for (let round = 0; round < 20 && claimed < total; round++) {
      const runs = await Promise.all([deliverDue(db, o), deliverDue(db, o), deliverDue(db, o)]);
      claimed += runs.reduce((n, r) => n + r.claimed, 0);
    }
    expect(claimed).toBe(total);
    expect(received).toHaveLength(total);
    const seen = new Set(received.map((r) => `${r.path} ${r.json.id}`));
    expect(seen.size).toBe(total);
    for (const id of ids) {
      expect((await deliveriesOf(id)).map((d) => [d.status, d.attempts])).toEqual(
        Array.from({ length: 4 }, () => ["succeeded", 1]),
      );
    }
  });

  it("lets another worker take a delivery whose lease ran out, and fences the late result", async () => {
    await endpoint("/lease");
    const eventId = await event();
    let started = false;
    let release = () => {};
    const slow: DeliverOptions["send"] = () =>
      new Promise((done) => {
        started = true;
        release = () => done({ ok: true, status: 200, error: null });
      });
    // Worker A claims and hangs.
    const a = deliverDue(db, opts({ send: slow, leaseMs: 60_000 }));
    for (let i = 0; i < 100 && !started; i++) await new Promise((r) => setTimeout(r, 20));
    expect(started).toBe(true);
    expect((await deliveriesOf(eventId))[0]!.attempts).toBe(1);
    // Within the lease, nobody else takes it; after it, worker B does (A presumably died).
    expect((await deliverDue(db, opts())).claimed).toBe(0);
    advance(60_000);
    script = [500];
    expect(await deliverDue(db, opts())).toMatchObject({ claimed: 1, retrying: 1 });
    // A's late success does not overwrite B's newer attempt.
    release();
    expect(await a).toMatchObject({ claimed: 1, succeeded: 0 });
    expect((await deliveriesOf(eventId))[0]).toMatchObject({
      status: "pending",
      attempts: 2,
      lastStatusCode: 500,
    });
  });
});
