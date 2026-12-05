import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as dotenv } from "dotenv";
import { recoverTypedDataAddress, type Hex } from "viem";
import { QUOTE_TYPES, quoteDomain } from "@certa/quoting";
import { LOCK_MANAGER, conforms, harness, type Harness } from "./testing.js";
import { bpsToPercent } from "./quotes.js";

dotenv({ path: "../../.env", quiet: true });
const url = process.env.DATABASE_URL;

const WALLET = "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E";

describe("bpsToPercent", () => {
  it("turns basis points into the engine's percent string", () => {
    expect([0, 5, 10, 50, 100, 125, 500].map(bpsToPercent)).toEqual([
      "0",
      "0.05",
      "0.1",
      "0.5",
      "1",
      "1.25",
      "5",
    ]);
  });
});

describe.skipIf(!url)("/v1 quotes and rates", { timeout: 30_000 }, () => {
  let h: Harness;
  let p: Awaited<ReturnType<Harness["partner"]>>;
  let customerId: string;

  beforeAll(async () => {
    h = harness();
    p = await h.partner();
    const c = await h.db.customer.create({
      data: {
        organisationId: p.orgId,
        mode: "test",
        name: "Acme GmbH",
        country: "DE",
        wallets: [WALLET],
        kybStatus: "approved",
      },
    });
    customerId = c.id;
  });
  afterAll(() => h.close());

  const quoteBody = () => ({
    pair: "USDC/EURC",
    side: "sell_base",
    usdcNotional: "1000000000",
    tenorSeconds: 30 * 86400,
    customerId,
  });

  it("gives a signed quote for the customer's wallet, in the spec's shape", async () => {
    const res = await h.post("/v1/quotes", quoteBody(), p.auth);
    expect(res.statusCode).toBe(201);
    const q = conforms("createQuote", res);
    expect(q).toMatchObject({
      mode: "test",
      customerId,
      wallet: WALLET,
      receiver: WALLET,
      usdcNotional: "1000000000",
      partnerMarkup: "0",
      status: "open",
    });
    // Valid 30 seconds (expiry is whole seconds).
    expect(Math.abs(Date.parse(q.expiresAt) - Date.parse(q.createdAt) - 30_000)).toBeLessThan(
      1_000,
    );

    // The signature is the PRICER's over the stored terms, with the organisation's partner id.
    const row = await h.db.quote.findUniqueOrThrow({ where: { id: q.id } });
    const org = await h.db.organisation.findUniqueOrThrow({ where: { id: p.orgId } });
    expect(row.partnerId).toBe(org.partnerId);
    expect(row.organisationId).toBe(p.orgId);
    const signer = await recoverTypedDataAddress({
      domain: quoteDomain(h.config.chain.id, LOCK_MANAGER),
      types: QUOTE_TYPES,
      primaryType: "Quote",
      message: {
        customer: row.customer as Hex,
        receiver: row.receiver as Hex,
        pairId: (await import("@certa/quoting")).pairIdOf("USDC/EURC"),
        side: 0,
        deliverAmount: BigInt(row.deliverAmount.toFixed()),
        receiveAmount: BigInt(row.receiveAmount.toFixed()),
        rate: BigInt(row.rate.toFixed()),
        fee: BigInt(row.fee.toFixed()),
        partnerMarkup: BigInt(row.partnerMarkup.toFixed()),
        deposit: BigInt(row.deposit.toFixed()),
        maturity: BigInt(Math.floor(row.maturity.getTime() / 1000)),
        expiry: BigInt(Math.floor(row.expiry.getTime() / 1000)),
        nonce: BigInt(row.nonce.toFixed()),
        partnerId: row.partnerId as Hex,
      },
      signature: q.signature.signature,
    });
    expect(signer).toBe(q.signature.signer);

    const got = await h.get(`/v1/quotes/${q.id}`, p.auth);
    expect(conforms("getQuote", got)).toEqual(q);
  });

  it("replays a quote for the same Idempotency-Key instead of pricing a second one", async () => {
    const key = randomUUID();
    const a = await h.post("/v1/quotes", quoteBody(), { ...p.auth, "idempotency-key": key });
    const b = await h.post("/v1/quotes", quoteBody(), { ...p.auth, "idempotency-key": key });
    expect(b.headers["idempotent-replayed"]).toBe("true");
    expect(b.json()).toEqual(a.json());
    expect(await h.db.quote.count({ where: { id: a.json().id } })).toBe(1);
  });

  it("shows a quote as expired after its 30 seconds", async () => {
    const q = (await h.post("/v1/quotes", quoteBody(), p.auth)).json();
    h.clock.advance(31_000);
    const got = await h.get(`/v1/quotes/${q.id}`, p.auth);
    expect(conforms("getQuote", got).status).toBe("expired");
  });

  it("refuses customers without approved KYB, unknown wallets and other partners' customers", async () => {
    const pending = await h.db.customer.create({
      data: {
        organisationId: p.orgId,
        mode: "test",
        name: "New Co",
        country: "FR",
        wallets: [WALLET],
      },
    });
    const kyb = await h.post("/v1/quotes", { ...quoteBody(), customerId: pending.id }, p.auth);
    expect(kyb.statusCode).toBe(422);
    expect(conforms("createQuote", kyb)).toMatchObject({
      code: "KYB_REQUIRED",
      field: "customerId",
    });

    const wallet = await h.post(
      "/v1/quotes",
      { ...quoteBody(), wallet: "0x0000000000000000000000000000000000000001" },
      p.auth,
    );
    expect(wallet.statusCode).toBe(400);
    expect(conforms("createQuote", wallet).field).toBe("wallet");

    const other = await h.partner();
    const theirs = await h.post("/v1/quotes", quoteBody(), other.auth);
    expect(theirs.statusCode).toBe(404);
    conforms("createQuote", theirs);
    const peek = await h.get(
      `/v1/quotes/${(await h.post("/v1/quotes", quoteBody(), p.auth)).json().id}`,
      other.auth,
    );
    expect(peek.statusCode).toBe(404);
  });

  it("applies a markup only for an active partner, within 0–500 bps", async () => {
    const off = await h.post("/v1/quotes", { ...quoteBody(), markupBps: 50 }, p.auth);
    expect(off.statusCode).toBe(422);
    expect(conforms("createQuote", off).code).toBe("PARTNER_NOT_ACTIVE");

    const org = await h.db.organisation.findUniqueOrThrow({ where: { id: p.orgId } });
    h.partners.add(org.partnerId);
    const on = await h.post("/v1/quotes", { ...quoteBody(), markupBps: 50 }, p.auth);
    expect(on.statusCode).toBe(201);
    // 0.5% of 1,000 USDC.
    expect(conforms("createQuote", on).partnerMarkup).toBe("5000000");

    const tooMuch = await h.post("/v1/quotes", { ...quoteBody(), markupBps: 501 }, p.auth);
    expect(tooMuch.statusCode).toBe(400);
    expect(conforms("createQuote", tooMuch).field).toBe("markupBps");
  });

  it("quotes for a customer token at the organisation's markup, paid to the customer's wallet", async () => {
    const ORIGIN = "https://app.partner.test";
    const q = await h.partner();
    const org = await h.db.organisation.update({
      where: { id: q.orgId },
      data: { markupBps: 25 },
    });
    h.partners.add(org.partnerId);
    const c = await h.db.customer.create({
      data: {
        organisationId: q.orgId,
        mode: "test",
        name: "Widget GmbH",
        country: "DE",
        wallets: [WALLET],
        kybStatus: "approved",
      },
    });
    const t = await h.post("/v1/customer-tokens", { customerId: c.id, origin: ORIGIN }, q.auth);
    expect(t.statusCode, t.body).toBe(201);
    const ct = { authorization: `Bearer ${t.json().token}`, origin: ORIGIN };
    const body = { ...quoteBody(), customerId: c.id };

    // The browser cannot strip the partner's markup or send the payout elsewhere.
    const noMarkup = await h.post("/v1/quotes", { ...body, markupBps: 0 }, ct);
    expect(noMarkup.statusCode).toBe(403);
    expect(conforms("createQuote", noMarkup)).toMatchObject({
      code: "FORBIDDEN",
      field: "markupBps",
    });
    const elsewhere = await h.post(
      "/v1/quotes",
      { ...body, receiver: "0x0000000000000000000000000000000000000001" },
      ct,
    );
    expect(elsewhere.statusCode).toBe(403);
    expect(conforms("createQuote", elsewhere)).toMatchObject({
      code: "FORBIDDEN",
      field: "receiver",
    });

    const ok = await h.post("/v1/quotes", body, ct);
    expect(ok.statusCode, ok.body).toBe(201);
    // 0.25% of 1,000 USDC, to the customer's own wallet.
    expect(conforms("createQuote", ok)).toMatchObject({
      partnerMarkup: "2500000",
      receiver: WALLET,
    });

    // The partner's server may still override both.
    const server = await h.post("/v1/quotes", { ...body, markupBps: 0 }, q.auth);
    expect(server.statusCode).toBe(201);
    expect(conforms("createQuote", server).partnerMarkup).toBe("0");
  });

  it("needs the quote scope; a read-only key cannot quote", async () => {
    const k = await h.post(
      "/v1/api-keys",
      { name: "ro", scopes: ["read"] },
      { cookie: p.cookie, "weaveos-organisation": p.orgId },
    );
    const res = await h.post("/v1/quotes", quoteBody(), {
      authorization: `Bearer ${k.json().secret}`,
    });
    expect(res.statusCode).toBe(403);
    expect(conforms("createQuote", res).code).toBe("FORBIDDEN");
  });

  it("gives indicative rates per tenor, unsigned and unstored", async () => {
    const before = await h.db.quote.count({ where: { organisationId: p.orgId } });
    const res = await h.get(
      `/v1/rates?pair=USDC/EURC&side=sell_base&usdcNotional=1000000000&tenorSeconds=604800,2592000`,
      p.auth,
    );
    expect(res.statusCode).toBe(200);
    const r = conforms("getRates", res);
    expect(r.rates.map((x: { tenorSeconds: number }) => x.tenorSeconds)).toEqual([604800, 2592000]);
    expect(await h.db.quote.count({ where: { organisationId: p.orgId } })).toBe(before);

    const short = await h.get(
      `/v1/rates?pair=USDC/EURC&side=sell_base&usdcNotional=1000000000&tenorSeconds=60`,
      p.auth,
    );
    expect(short.statusCode).toBe(400);
    expect(conforms("getRates", short).code).toBe("TENOR_OUT_OF_RANGE");
  });
});

describe.skipIf(!url)("/v1 quotes: the per-customer cap", { timeout: 30_000 }, () => {
  let h: Harness;
  beforeAll(() => {
    h = harness({ quotesPerMinute: 1 });
  });
  afterAll(() => h.close());

  it("answers 429 with Retry-After: the seconds until the minute's window frees", async () => {
    const p = await h.partner();
    const c = await h.db.customer.create({
      data: {
        organisationId: p.orgId,
        mode: "test",
        name: "Busy GmbH",
        country: "DE",
        wallets: [WALLET],
        kybStatus: "approved",
      },
    });
    const body = {
      pair: "USDC/EURC",
      side: "sell_base",
      usdcNotional: "1000000000",
      tenorSeconds: 30 * 86400,
      customerId: c.id,
    };
    expect((await h.post("/v1/quotes", body, p.auth)).statusCode).toBe(201);
    const res = await h.post("/v1/quotes", body, p.auth);
    expect(res.statusCode).toBe(429);
    expect(conforms("createQuote", res).code).toBe("RATE_LIMITED");
    const nowMs = h.clock.now().getTime();
    const left = Math.max(1, Math.ceil((60_000 - (nowMs % 60_000)) / 1000));
    expect(res.headers["retry-after"]).toBe(String(left));
  });
});
