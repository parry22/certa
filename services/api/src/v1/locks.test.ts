import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { decodeFunctionData, type Hex } from "viem";
import { linkLockChange } from "@certa/platform";
import { LOCK_ABI, mirrorFor, settlementPreview } from "./locks.js";
import { activateLock, conforms, harness, type Harness } from "./testing.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

const WALLET = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";

describe("waiting for the mirror of a lock confirmed from its receipt", () => {
  const fakeDb = (linkAfterReads: number) => {
    let reads = 0;
    const mirror = { id: "m1", onchainId: "7" };
    return {
      reads: () => reads,
      db: {
        apiLock: {
          findUnique: async () => ({ lockId: ++reads >= linkAfterReads ? "m1" : null }),
        },
        lock: {
          findUnique: async ({ where }: { where: { id: string } }) =>
            where.id === "m1" ? mirror : null,
        },
      } as never,
      mirror,
    };
  };

  it("returns a mirror it already has without reading", async () => {
    const f = fakeDb(1);
    await expect(mirrorFor(f.db, { id: "a" }, f.mirror as never, 1_000, 1)).resolves.toBe(f.mirror);
    expect(f.reads()).toBe(0);
  });

  it("waits until the indexer links the lock", async () => {
    const f = fakeDb(3);
    await expect(mirrorFor(f.db, { id: "a" }, null, 5_000, 1)).resolves.toBe(f.mirror);
    expect(f.reads()).toBe(3);
  });

  it("answers 409 'being indexed' when the wait runs out", async () => {
    const f = fakeDb(Number.POSITIVE_INFINITY);
    await expect(mirrorFor(f.db, { id: "a" }, null, 30, 5)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/being indexed/),
    });
    await expect(mirrorFor(f.db, { id: "a" }, null, 0)).rejects.toMatchObject({ status: 409 });
  });
});

describe("settlement preview", () => {
  const q = (side: string) =>
    ({
      side,
      deliverAmount: { toFixed: () => "1000000000" }, // 1,000
      receiveAmount: { toFixed: () => "918000000" }, // 918
      rate: { toFixed: () => "918000000000000000" },
    }) as never;
  it("values the delivery at the market rate, rounded down, and the gain against it", () => {
    expect(settlementPreview("l", q("sell_base"), 917_500_000_000_000_000n)).toMatchObject({
      valueAtMarket: "917500000",
      gainVsMarket: "500000",
      lockedRate: "0.918",
      marketRate: "0.9175",
    });
    // buy_base: delivers EURC, receives USDC; value = deliver / rate.
    expect(settlementPreview("l", q("buy_base"), 3n * 10n ** 18n).valueAtMarket).toBe("333333333");
    expect(settlementPreview("l", q("sell_base"), 10n ** 18n).gainVsMarket).toBe("-82000000");
  });
});

describe.skipIf(!url)("/v1 locks", { timeout: 60_000 }, () => {
  let h: Harness;
  let p: Awaited<ReturnType<Harness["partner"]>>;
  let customerId: string;
  let managed: { id: string; wallet: string };

  beforeAll(async () => {
    h = harness();
    p = await h.partner();
    const mk = async (managedWallet: boolean) =>
      (
        await h.post(
          "/v1/customers",
          { name: "Acme", country: "DE", wallets: [WALLET], managedWallet },
          p.auth,
        )
      ).json();
    const c = await mk(false);
    const m = await mk(true);
    await h.db.customer.updateMany({
      where: { id: { in: [c.id, m.id] } },
      data: { kybStatus: "approved" },
    });
    customerId = c.id;
    managed = { id: m.id, wallet: m.managedWallet };
  });
  afterAll(() => h.close());

  const quote = async (extra: object = {}) => {
    const r = await h.post(
      "/v1/quotes",
      {
        pair: "USDC/EURC",
        side: "sell_base",
        usdcNotional: "1000000000",
        tenorSeconds: 7 * 86400,
        customerId,
        ...extra,
      },
      p.auth,
    );
    expect(r.statusCode).toBe(201);
    return r.json();
  };

  const activate = (apiLockId: string) => activateLock(h, apiLockId);

  it("accepts a quote once: unsigned transactions, replay-safe, never a second lock", async () => {
    const q = await quote();
    const key = randomUUID();
    const res = await h.post("/v1/locks", { quoteId: q.id }, { ...p.auth, "idempotency-key": key });
    expect(res.statusCode).toBe(201);
    const l = conforms("createLock", res);
    expect(l).toMatchObject({
      status: "pending",
      quoteId: q.id,
      customerId,
      wallet: WALLET,
      deposit: q.deposit,
      submitted: [],
      chain: { chainId: h.config.chain.id, lockId: null, createTx: null, closeTx: null },
    });
    const [approve, create] = l.transactions;
    const ap = decodeFunctionData({ abi: LOCK_ABI, data: approve.data as Hex });
    expect(ap.functionName).toBe("approve");
    expect(ap.args).toEqual([
      h.chain.lockManager,
      BigInt(q.deposit) + BigInt(q.fee) + BigInt(q.partnerMarkup),
    ]);
    expect(approve.to).toBe(h.chain.usdc);
    const cr = decodeFunctionData({ abi: LOCK_ABI, data: create.data as Hex });
    expect(cr.functionName).toBe("createLock");
    const [terms, sig] = cr.args as unknown as [Record<string, unknown>, Hex];
    expect(sig).toBe(q.signature.signature);
    expect(terms).toMatchObject({
      customer: WALLET,
      deliverAmount: BigInt(q.deliverAmount),
      receiveAmount: BigInt(q.receiveAmount),
      deposit: BigInt(q.deposit),
      maturity: BigInt(Date.parse(q.maturity) / 1000),
      expiry: BigInt(Date.parse(q.expiresAt) / 1000),
    });

    const replay = await h.post(
      "/v1/locks",
      { quoteId: q.id },
      { ...p.auth, "idempotency-key": key },
    );
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.json().id).toBe(l.id);
    const again = await h.post("/v1/locks", { quoteId: q.id }, p.auth);
    expect(again.statusCode).toBe(409);
    expect(conforms("createLock", again).code).toBe("QUOTE_USED");
    expect(await h.db.apiLock.count({ where: { quoteId: q.id } })).toBe(1);
    expect((await h.get(`/v1/quotes/${q.id}`, p.auth)).json().status).toBe("used");
  });

  it("creates one lock when many requests race for the same quote", async () => {
    const q = await quote();
    const sameKey = randomUUID();
    const results = await Promise.all([
      ...Array.from({ length: 6 }, () =>
        h.post("/v1/locks", { quoteId: q.id }, { ...p.auth, "idempotency-key": sameKey }),
      ),
      ...Array.from({ length: 6 }, () => h.post("/v1/locks", { quoteId: q.id }, p.auth)),
    ]);
    for (const r of results) conforms("createLock", r);
    const ids = new Set(results.filter((r) => r.statusCode === 201).map((r) => r.json().id));
    expect(ids.size).toBe(1);
    expect(results.every((r) => [201, 409].includes(r.statusCode))).toBe(true);
    expect(await h.db.apiLock.count({ where: { quoteId: q.id } })).toBe(1);
  });

  it("refuses an expired quote", async () => {
    const q = await quote();
    h.clock.advance(31_000);
    const res = await h.post("/v1/locks", { quoteId: q.id }, p.auth);
    expect(res.statusCode).toBe(422);
    expect(conforms("createLock", res).code).toBe("QUOTE_EXPIRED");
  });

  it("executes with the customer's WeaveOS-held wallet, and records nothing if the chain refuses", async () => {
    const q = await quote({ customerId: managed.id, wallet: managed.wallet });
    h.chain.failSends = true;
    const failed = await h.post("/v1/locks", { quoteId: q.id, execution: "managed" }, p.auth);
    h.chain.failSends = false;
    expect(failed.statusCode).toBe(422);
    expect(conforms("createLock", failed).code).toBe("TRANSACTION_FAILED");
    expect(await h.db.apiLock.count({ where: { quoteId: q.id } })).toBe(0);

    const before = h.sends.length;
    const res = await h.post("/v1/locks", { quoteId: q.id, execution: "managed" }, p.auth);
    expect(res.statusCode).toBe(201);
    const l = conforms("createLock", res);
    expect(l.transactions).toEqual([]);
    expect(l.submitted).toHaveLength(2);
    expect(h.sends.length).toBe(before + 1);
    const row = await h.db.apiLock.findUniqueOrThrow({ where: { id: l.id } });
    expect(row.submittedTxs).toEqual(l.submitted);

    // Managed execution needs the quote to be for the managed wallet.
    const plain = await quote();
    const wrong = await h.post("/v1/locks", { quoteId: plain.id, execution: "managed" }, p.auth);
    expect(wrong.statusCode).toBe(422);
    expect(conforms("createLock", wrong).field).toBe("execution");
  });

  it("marks a managed lock active from its receipt; the indexer keeps that confirmedAt", async () => {
    const q = await quote({ customerId: managed.id, wallet: managed.wallet });
    const confirmedAt = new Date(h.clock.now().getTime() + 1_000);
    h.chain.confirmAt = confirmedAt;
    let res;
    try {
      res = await h.post("/v1/locks", { quoteId: q.id, execution: "managed" }, p.auth);
    } finally {
      h.chain.confirmAt = null;
    }
    expect(res.statusCode).toBe(201);
    const l = conforms("createLock", res);
    expect(l).toMatchObject({
      status: "active",
      confirmedAt: confirmedAt.toISOString(),
      openedAt: null,
      chain: { lockId: null },
    });
    expect(conforms("getLock", await h.get(`/v1/locks/${l.id}`, p.auth))).toMatchObject({
      status: "active",
      confirmedAt: confirmedAt.toISOString(),
    });
    // Confirmed, but not mirrored yet: routes that need LockManager's id say to retry shortly.
    h.clock.advance(4_000_000);
    const early = await h.post(`/v1/locks/${l.id}/settle`, {}, p.auth);
    expect(early.statusCode).toBe(409);
    expect(conforms("settleLock", early).message).toMatch(/being indexed/);

    // The indexer then links the mirror row: still active, same confirmedAt, one lock.created.
    const row = await h.db.quote.findUniqueOrThrow({ where: { id: q.id } });
    const mirror = await h.db.lock.create({
      data: {
        chainId: h.config.chain.id,
        onchainId: String(Math.floor(Math.random() * 1e12)),
        customer: row.customer,
        receiver: row.receiver,
        pair: row.pair,
        side: row.side,
        status: "active",
        usdcNotional: row.usdcNotional,
        deliverAmount: row.deliverAmount,
        receiveAmount: row.receiveAmount,
        rate: row.rate,
        deposit: row.deposit,
        reserve: "1",
        fee: row.fee,
        partnerMarkup: row.partnerMarkup,
        partnerId: row.partnerId,
        openedAt: new Date(confirmedAt.getTime() + 15_000),
        maturity: row.maturity,
        createTx: `0x${"cf".repeat(32)}`,
      },
    });
    await linkLockChange(
      h.db,
      { kind: "created", mirrorId: mirror.id, quoteNonce: BigInt(row.nonce.toFixed()) },
      h.clock.now(),
    );
    const linked = conforms("getLock", await h.get(`/v1/locks/${l.id}`, p.auth));
    expect(linked).toMatchObject({
      status: "active",
      confirmedAt: confirmedAt.toISOString(),
      chain: { lockId: mirror.onchainId.toFixed() },
    });
    const created = await h.db.event.findMany({
      where: { organisationId: p.orgId, type: "lock.created" },
    });
    expect(created.filter((e) => (e.data as { id: string }).id === l.id)).toHaveLength(1);
  });

  it("leaves a managed lock pending when its receipt shows no LockCreated", async () => {
    const q = await quote({ customerId: managed.id, wallet: managed.wallet });
    const res = await h.post("/v1/locks", { quoteId: q.id, execution: "managed" }, p.auth);
    expect(conforms("createLock", res)).toMatchObject({ status: "pending", confirmedAt: null });
  });

  it("never sends a managed lock twice when the database fails after the send", async () => {
    const q = await quote({ customerId: managed.id, wallet: managed.wallet });
    const send = h.chain.send;
    // The chain takes the lock, then the database refuses what comes back (a NUL byte is not
    // valid text in Postgres): the transaction rolls back after the send.
    h.chain.send = async (key, calls) => (await send(key, calls)).map((x) => `${x}\u0000` as Hex);
    const key = randomUUID();
    const before = h.sends.length;
    let failed;
    try {
      failed = await h.post(
        "/v1/locks",
        { quoteId: q.id, execution: "managed", reference: "inv-1" },
        { ...p.auth, "idempotency-key": key },
      );
    } finally {
      h.chain.send = send;
    }
    expect(failed.statusCode).toBe(500);
    expect(h.sends.length).toBe(before + 1);
    expect(await h.db.apiLock.count({ where: { quoteId: q.id } })).toBe(0);

    // The retry, after the quote expired: nothing sent, the lock recorded as it was asked for,
    // for the indexer to link by the quote's nonce.
    h.clock.advance(60_000);
    const retry = await h.post(
      "/v1/locks",
      { quoteId: q.id, execution: "managed", reference: "inv-1" },
      { ...p.auth, "idempotency-key": key },
    );
    expect(retry.statusCode, retry.body).toBe(201);
    expect(h.sends.length).toBe(before + 1);
    const l = conforms("createLock", retry);
    expect(l).toMatchObject({ status: "pending", reference: "inv-1", submitted: [] });
    const row = await h.db.apiLock.findUniqueOrThrow({ where: { id: l.id } });
    expect(row.execution).toBe("managed");
  });

  it("answers a managed retry with the lock the indexer linked, completed, and refuses anyone else", async () => {
    const q = await quote({ customerId: managed.id, wallet: managed.wallet });
    const send = h.chain.send;
    h.chain.send = async (key, calls) => (await send(key, calls)).map((x) => `${x}\u0000` as Hex);
    const before = h.sends.length;
    const key = randomUUID();
    const body = { quoteId: q.id, execution: "managed", reference: "inv-2" };
    let failed;
    try {
      failed = await h.post("/v1/locks", body, { ...p.auth, "idempotency-key": key });
    } finally {
      h.chain.send = send;
    }
    expect(failed.statusCode).toBe(500);
    expect(await h.db.apiLock.count({ where: { quoteId: q.id } })).toBe(0);

    // The indexer sees LockCreated before the client retries: it links the lock to the quote
    // by nonce, as an unsigned lock without the reference.
    const row = await h.db.quote.findUniqueOrThrow({ where: { id: q.id } });
    const mirror = await h.db.lock.create({
      data: {
        chainId: h.config.chain.id,
        onchainId: String(Math.floor(Math.random() * 1e12)),
        customer: row.customer,
        receiver: row.receiver,
        pair: row.pair,
        side: row.side,
        status: "active",
        usdcNotional: row.usdcNotional,
        deliverAmount: row.deliverAmount,
        receiveAmount: row.receiveAmount,
        rate: row.rate,
        deposit: row.deposit,
        reserve: "1",
        fee: row.fee,
        partnerMarkup: row.partnerMarkup,
        partnerId: row.partnerId,
        openedAt: h.clock.now(),
        maturity: row.maturity,
        createTx: `0x${"ce".repeat(32)}`,
      },
    });
    const linkedId = await linkLockChange(
      h.db,
      { kind: "created", mirrorId: mirror.id, quoteNonce: BigInt(row.nonce.toFixed()) },
      h.clock.now(),
    );
    const linked = await h.db.apiLock.findUniqueOrThrow({ where: { id: linkedId! } });
    expect(linked).toMatchObject({ execution: "unsigned", reference: null, status: "active" });

    // Another key of the same organisation did not make the quote: still refused.
    const other = await h.post(
      "/v1/api-keys",
      { name: "other", scopes: ["read", "quote", "lock"] },
      { cookie: p.cookie, "weaveos-organisation": p.orgId },
    );
    const otherAuth = { authorization: `Bearer ${other.json().secret as string}` };
    const refused = await h.post("/v1/locks", body, otherAuth);
    expect(refused.statusCode).toBe(409);
    expect(conforms("createLock", refused).code).toBe("QUOTE_USED");
    // The same caller without `managed` is not a managed retry: refused as before.
    const unsigned = await h.post("/v1/locks", { quoteId: q.id, reference: "inv-2" }, p.auth);
    expect(unsigned.statusCode).toBe(409);
    expect(await h.db.apiLock.findUniqueOrThrow({ where: { id: linked.id } })).toMatchObject({
      execution: "unsigned",
      reference: null,
    });

    // The caller that made the quote retries (after its expiry): the linked lock comes back,
    // managed and with its reference, and nothing is sent again.
    h.clock.advance(60_000);
    const retry = await h.post("/v1/locks", body, { ...p.auth, "idempotency-key": key });
    expect(retry.statusCode, retry.body).toBe(200);
    const l = conforms("createLock", retry);
    expect(l).toMatchObject({
      id: linked.id,
      status: "active",
      reference: "inv-2",
      transactions: [],
      submitted: [],
      chain: { lockId: mirror.onchainId.toFixed(), createTx: mirror.createTx },
    });
    expect(h.sends.length).toBe(before + 1);
    const stored = await h.db.apiLock.findUniqueOrThrow({ where: { id: linked.id } });
    expect(stored).toMatchObject({ execution: "managed", reference: "inv-2", lockId: mirror.id });
    expect(await h.db.apiLock.count({ where: { quoteId: q.id } })).toBe(1);

    // Asked again (a new key): the same lock, unchanged. A different reference is refused.
    const again = await h.post("/v1/locks", body, p.auth);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(l);
    const otherRef = await h.post("/v1/locks", { ...body, reference: "inv-3" }, p.auth);
    expect(otherRef.statusCode).toBe(409);
  });

  it("lists with filters and reads one lock", async () => {
    const q = await quote();
    const l = (await h.post("/v1/locks", { quoteId: q.id }, p.auth)).json();
    const got = await h.get(`/v1/locks/${l.id}`, p.auth);
    expect(conforms("getLock", got).id).toBe(l.id);
    const list = conforms(
      "listLocks",
      await h.get(`/v1/locks?status=pending&customerId=${customerId}&limit=100`, p.auth),
    );
    expect(list.data.map((x: { id: string }) => x.id)).toContain(l.id);
    const none = conforms(
      "listLocks",
      await h.get(`/v1/locks?maturityTo=2000-01-01T00:00:00Z`, p.auth),
    );
    expect(none.data).toEqual([]);
    const other = await h.partner();
    expect((await h.get(`/v1/locks/${l.id}`, other.auth)).statusCode).toBe(404);
    const preview = await h.get(`/v1/locks/${l.id}/preview?marketRate=0.9`, p.auth);
    expect(conforms("previewSettlement", preview).lockId).toBe(l.id);
  });

  it("settles only an active, matured lock, with the delivery approval first", async () => {
    const q = await quote();
    const l = (await h.post("/v1/locks", { quoteId: q.id }, p.auth)).json();
    const pending = await h.post(`/v1/locks/${l.id}/settle`, {}, p.auth);
    expect(pending.statusCode).toBe(409);
    expect(conforms("settleLock", pending).code).toBe("WRONG_STATE");

    const { onchainId } = await activate(l.id);
    const early = await h.post(`/v1/locks/${l.id}/settle`, {}, p.auth);
    expect(early.statusCode).toBe(409);

    h.clock.advance(Date.parse(q.maturity) + 1_000 - h.clock.now().getTime());
    const res = await h.post(`/v1/locks/${l.id}/settle`, {}, p.auth);
    expect(res.statusCode).toBe(200);
    const s = conforms("settleLock", res);
    expect(s.status).toBe("active");
    expect(s.chain.lockId).toBe(onchainId.toString());
    const [approve, settle] = s.transactions;
    expect(approve.to).toBe(h.chain.usdc); // sell_base delivers USDC
    expect(decodeFunctionData({ abi: LOCK_ABI, data: approve.data }).args).toEqual([
      h.chain.settlement,
      BigInt(q.deliverAmount),
    ]);
    expect(settle.to).toBe(h.chain.settlement);
    expect(decodeFunctionData({ abi: LOCK_ABI, data: settle.data }).args).toEqual([onchainId]);
  });

  it("reports limits for a customer and for the partner", async () => {
    const q = await quote();
    const l = (await h.post("/v1/locks", { quoteId: q.id }, p.auth)).json();
    const before = conforms(
      "getLimits",
      await h.get(`/v1/limits?customerId=${customerId}`, p.auth),
    );
    await activate(l.id);
    const after = conforms("getLimits", await h.get(`/v1/limits?customerId=${customerId}`, p.auth));
    expect(BigInt(after.open) - BigInt(before.open)).toBe(BigInt(q.usdcNotional));
    expect(after).toMatchObject({ scope: "customer", customerId, perLock: "100000000000" });
    expect(BigInt(after.remaining)).toBeLessThanOrEqual(BigInt(after.perLock));
    const partner = conforms("getLimits", await h.get("/v1/limits", p.auth));
    expect(partner).toMatchObject({ scope: "partner", customerId: null });
    expect(BigInt(partner.open)).toBeGreaterThanOrEqual(BigInt(q.usdcNotional));
    const missing = await h.get(`/v1/limits?customerId=${randomUUID()}`, p.auth);
    expect(missing.statusCode).toBe(404);
  });

  it("prices a cancellation, signed for 30 seconds, never negative", async () => {
    const q = await quote();
    const l = (await h.post("/v1/locks", { quoteId: q.id }, p.auth)).json();
    const notYet = await h.post(`/v1/locks/${l.id}/cancel`, { previewOnly: true }, p.auth);
    expect(notYet.statusCode).toBe(409);
    conforms("cancelLock", notYet);

    const { onchainId } = await activate(l.id);
    const preview = conforms(
      "cancelLock",
      await h.post(`/v1/locks/${l.id}/cancel`, { previewOnly: true }, p.auth),
    );
    expect(preview.transactions).toEqual([]);
    expect(BigInt(preview.cost)).toBeGreaterThanOrEqual(0n);
    expect(BigInt(preview.refund) + BigInt(preview.cost) - BigInt(preview.extraDue)).toBe(
      BigInt(q.deposit),
    );
    expect(Date.parse(preview.expiresAt) - h.clock.now().getTime()).toBeLessThanOrEqual(30_000);

    const res = conforms("cancelLock", await h.post(`/v1/locks/${l.id}/cancel`, {}, p.auth));
    const call = res.transactions.at(-1);
    expect(call.to).toBe(h.chain.lockManager);
    const decoded = decodeFunctionData({ abi: LOCK_ABI, data: call.data });
    expect(decoded.functionName).toBe("cancelLock");
    const [id, terms] = decoded.args as unknown as [bigint, { cost: bigint }];
    expect(id).toBe(onchainId);
    expect(terms.cost).toBe(BigInt(res.cost));
  });
});

describe.skipIf(!url)(
  "/v1 locks: reference and early-exit price bound",
  { timeout: 60_000 },
  () => {
    let h: Harness;
    beforeAll(() => {
      h = harness();
    });
    afterAll(() => h.close());

    /** A partner of its own (a rate move applies to the whole organisation) and a customer. */
    async function setup() {
      const p = await h.partner();
      const c = (
        await h.post("/v1/customers", { name: "Acme", country: "DE", wallets: [WALLET] }, p.auth)
      ).json();
      await h.db.customer.update({ where: { id: c.id }, data: { kybStatus: "approved" } });
      const lock = async (extra: object = {}) => {
        const q = await h.post(
          "/v1/quotes",
          {
            pair: "USDC/EURC",
            side: "sell_base",
            usdcNotional: "1000000000",
            tenorSeconds: 7 * 86400,
            customerId: c.id,
          },
          p.auth,
        );
        expect(q.statusCode, q.body).toBe(201);
        const res = await h.post("/v1/locks", { quoteId: q.json().id, ...extra }, p.auth);
        expect(res.statusCode, res.body).toBe(201);
        return conforms("createLock", res);
      };
      return { p, customerId: c.id as string, lock };
    }

    it("stores the partner's reference, returns it (null when unset) and filters by it", async () => {
      const { p, lock } = await setup();
      const labelled = await lock({ reference: "Payroll Jan 2027" });
      expect(labelled.reference).toBe("Payroll Jan 2027");
      const plain = await lock();
      expect(plain.reference).toBeNull();
      expect(conforms("getLock", await h.get(`/v1/locks/${labelled.id}`, p.auth)).reference).toBe(
        "Payroll Jan 2027",
      );
      expect(
        conforms("getLock", await h.get(`/v1/locks/${plain.id}`, p.auth)).reference,
      ).toBeNull();
      const list = conforms(
        "listLocks",
        await h.get(`/v1/locks?reference=${encodeURIComponent("Payroll Jan 2027")}`, p.auth),
      );
      expect(list.data.map((x: { id: string }) => x.id)).toEqual([labelled.id]);
      // Off-chain only: nothing the wallet signs carries it.
      for (const t of labelled.transactions) {
        expect(t.data).not.toContain(Buffer.from("Payroll").toString("hex"));
      }
      const tooLong = await h.post(
        "/v1/locks",
        { quoteId: plain.quoteId, reference: "x".repeat(101) },
        p.auth,
      );
      expect(tooLong.statusCode).toBe(400);
      expect(conforms("createLock", tooLong).field).toBe("reference");
    });

    it("refuses to cancel above maxCost (PRICE_MOVED) and changes nothing", async () => {
      const { p, lock } = await setup();
      const l = await lock();
      await activateLock(h, l.id);
      const preview = conforms(
        "cancelLock",
        await h.post(`/v1/locks/${l.id}/cancel`, { previewOnly: true }, p.auth),
      );
      // At the same moment and market, maxCost = the previewed cost goes through.
      const same = await h.post(`/v1/locks/${l.id}/cancel`, { maxCost: preview.cost }, p.auth);
      expect(same.statusCode, same.body).toBe(200);
      expect(conforms("cancelLock", same).cost).toBe(preview.cost);

      // The market moves against the customer before they confirm.
      const move = await h.post("/v1/sandbox/scenarios", { type: "rate_move", bps: -300 }, p.auth);
      expect(move.statusCode, move.body).toBe(201);
      const moved = conforms(
        "cancelLock",
        await h.post(`/v1/locks/${l.id}/cancel`, { previewOnly: true }, p.auth),
      );
      expect(BigInt(moved.cost)).toBeGreaterThan(BigInt(preview.cost));

      const audits = () =>
        h.db.auditLog.count({
          where: { target: `api_lock:${l.id}`, action: "lock.cancel_requested" },
        });
      const before = { audits: await audits(), sends: h.sends.length };
      const refused = await h.post(`/v1/locks/${l.id}/cancel`, { maxCost: preview.cost }, p.auth);
      expect(refused.statusCode).toBe(422);
      const err = conforms("cancelLock", refused);
      expect(err).toMatchObject({
        code: "PRICE_MOVED",
        field: "maxCost",
        detail: { cost: moved.cost, maxCost: preview.cost },
      });
      expect(await audits()).toBe(before.audits);
      expect(h.sends.length).toBe(before.sends);
      expect((await h.db.apiLock.findUniqueOrThrow({ where: { id: l.id } })).status).toBe("active");

      // A bound at or above the new cost goes through, at that cost.
      const ok = await h.post(`/v1/locks/${l.id}/cancel`, { maxCost: moved.cost }, p.auth);
      expect(ok.statusCode, ok.body).toBe(200);
      const body = conforms("cancelLock", ok);
      expect(body.cost).toBe(moved.cost);
      const call = body.transactions.at(-1);
      const [, terms] = decodeFunctionData({ abi: LOCK_ABI, data: call.data }).args as unknown as [
        bigint,
        { cost: bigint },
      ];
      expect(terms.cost).toBe(BigInt(moved.cost));
    });
  },
);
