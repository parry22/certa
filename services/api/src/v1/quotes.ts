/**
 * Quotes and indicative rates on /v1 (decision P1): the moved quote engine, for an
 * organisation's customer, with the partner's markup (P13).
 */
import { getAddress } from "viem";
import { formatWad } from "@certa/pricing-model";
import {
  PrismaQuoteStore,
  Refusal,
  createQuote,
  indicativeRates,
  type CancelQuoteSigner,
  type EngineDeps,
  type StoredQuote,
} from "@certa/quoting";
import type { PAIRS } from "@certa/types";
import { quoteData, quoteExpiry, type Db, type Principal, type QuoteStatus } from "@certa/platform";
import { ApiError, notFound, type ErrorCode } from "./errors.js";
import type { V1Router } from "./router.js";

export interface QuotingDeps {
  /** The engine without its store: /v1 stores each quote in the request's transaction. */
  engine: Omit<EngineDeps, "quotes" | "signer"> & {
    signer: EngineDeps["signer"] & CancelQuoteSigner;
  };
  /** Signs cancel quotes under WindowLockManager's domain, where window locks are deployed. */
  windowCancelSigner?: CancelQuoteSigner;
  /** Whether FeeRouter will pay a markup to this partner id (an active partner). */
  partnerActive(partnerId: string): Promise<boolean>;
}

export type QuoteBody = {
  pair: (typeof PAIRS)[number];
  side: "sell_base" | "buy_base";
  usdcNotional: string;
  tenorSeconds?: number;
  maturity?: string;
  /** Window locks (2026-12-04): drawdowns allowed from then until maturity. */
  windowStart?: string;
  customerId: string;
  wallet?: string;
  receiver?: string;
  markupBps?: number;
};

/**
 * Seconds until a refused quote may be retried. The per-customer cap counts in fixed one-minute
 * windows, so without timing from the engine it is the seconds left in the current minute.
 */
export function retryAfterSeconds(e: Refusal, now: Date): number {
  const given = e.detail?.retryAfterSeconds;
  if (typeof given === "number" && Number.isFinite(given)) return Math.max(1, Math.ceil(given));
  return Math.max(1, Math.ceil((60_000 - (now.getTime() % 60_000)) / 1000));
}

/** Map an engine refusal to the public error. `now` is the engine's clock, for Retry-After. */
export function refusal(e: unknown, now: Date = new Date()): never {
  if (e instanceof Refusal) {
    const issues = (e.detail?.issues ?? []) as Array<{ path: string }>;
    throw new ApiError(
      e.status,
      e.code as ErrorCode,
      e.message,
      issues[0]?.path ? issues[0].path : null,
      e.detail,
      // Every 429 says when to come back (decision P11).
      e.status === 429 ? { "Retry-After": String(retryAfterSeconds(e, now)) } : {},
    );
  }
  throw e;
}

const unavailable = () =>
  new ApiError(
    503,
    "UNAVAILABLE",
    "Quotes are not available in this environment yet: no quote signer or LockManager is configured.",
  );

/** bps of notional as the engine's percent string: 50 → "0.5", 125 → "1.25". */
export const bpsToPercent = (b: number) =>
  `${Math.floor(b / 100)}.${String(b % 100).padStart(2, "0")}`.replace(/\.?0+$/, "") || "0";

export async function quoteStatus(db: Db, q: { id: string; expiry: Date }, now: Date) {
  const lock = await db.apiLock.findUnique({ where: { quoteId: q.id }, select: { status: true } });
  // An accepted quote that never reached the chain is expired, as its quote.expired event says.
  if (lock && lock.status !== "expired") return "used" as const;
  // The sandbox can expire a quote early (POST /v1/sandbox/quotes/{id}/expire).
  return (await quoteExpiry(db, q)) <= now ? ("expired" as const) : ("open" as const);
}

/** Customer tokens act for one customer only: anything else reads as not found. */
export const ownCustomer = (p: Principal) => (p.customerId ? { customerId: p.customerId } : {});

export const quoteView = (
  q: StoredQuote & { createdAt?: Date },
  status: QuoteStatus,
  signer: string,
) => quoteData(q, status, signer);

/** The customer, in this organisation and mode, or 404. */
export async function customerOf(db: Db, p: Principal, id: string) {
  if (p.customerId && p.customerId !== id) throw notFound("customer");
  const c = await db.customer.findFirst({
    where: { id, organisationId: p.organisationId, mode: p.mode },
  });
  if (!c) throw notFound("customer");
  return c;
}

/** Who made a request, as a quote stores it (hashed, in `apiKeyHash`). */
export const callerOf = (p: Principal) => `${p.actor.kind}:${p.actor.id}`;

/**
 * POST /v1/quotes for one customer of the principal's organisation: the customer, KYB, wallet
 * and markup checks, then the engine (its refusals as ApiErrors). Hedge rules quote through
 * this too, so a scheduled run meets exactly the checks a partner's own request does.
 */
export async function quoteForCustomer(
  d: QuotingDeps,
  c: { db: Db; principal: Principal; body: QuoteBody },
): Promise<{ stored: StoredQuote & { createdAt: Date }; signer: string }> {
  const p = c.principal;
  const b = c.body;
  // A customer token lives in the customer's browser: the markup and where the payout goes
  // are the partner's to choose, from its server (decision X9).
  if (p.customerId) {
    for (const field of ["markupBps", "receiver"] as const) {
      if (b[field] !== undefined) {
        throw new ApiError(
          403,
          "FORBIDDEN",
          `A customer token cannot set ${field}. Leave it out: the organisation's default markup applies and the payout goes to the customer's wallet. To set it, quote from your server with an API key.`,
          field,
        );
      }
    }
  }
  const customer = await customerOf(c.db, p, b.customerId);
  if (customer.kybStatus !== "approved") {
    throw new ApiError(
      422,
      "KYB_REQUIRED",
      `This customer's business checks are ${customer.kybStatus.replace("_", " ")}. Quotes and locks need them approved: POST /v1/customers/{id}/kyb.`,
      "customerId",
    );
  }
  const wallets = [
    ...customer.wallets,
    ...(customer.managedWallet ? [customer.managedWallet] : []),
  ];
  if (wallets.length === 0) {
    throw new ApiError(400, "INVALID_REQUEST", "This customer has no wallet yet.", "customerId");
  }
  const wallet = b.wallet ? getAddress(b.wallet) : wallets[0]!;
  if (!wallets.includes(wallet)) {
    throw new ApiError(
      400,
      "INVALID_REQUEST",
      "That wallet is not one of this customer's.",
      "wallet",
    );
  }
  const org = await c.db.organisation.findUniqueOrThrow({ where: { id: p.organisationId } });
  const markupBps = b.markupBps ?? org.markupBps;
  if (markupBps > 0 && !(await d.partnerActive(org.partnerId))) {
    throw new ApiError(
      422,
      "PARTNER_NOT_ACTIVE",
      "A markup needs your payout address set up on-chain first. In the sandbox, POST /v1/sandbox/partner/activate does it; otherwise quote with markupBps 0.",
      "markupBps",
    );
  }
  const engine: EngineDeps = { ...d.engine, quotes: new PrismaQuoteStore(c.db) };
  const q = await createQuote(
    engine,
    "",
    {
      pair: b.pair,
      side: b.side,
      usdcNotional: b.usdcNotional,
      ...(b.tenorSeconds !== undefined ? { tenorSeconds: b.tenorSeconds } : {}),
      ...(b.maturity !== undefined ? { maturity: Math.floor(Date.parse(b.maturity) / 1000) } : {}),
      ...(b.windowStart !== undefined
        ? { windowStart: Math.floor(Date.parse(b.windowStart) / 1000) }
        : {}),
      customer: wallet,
      ...(b.receiver ? { receiver: b.receiver } : {}),
      tier: org.feeTier,
      partnerId: org.partnerId,
      ...(markupBps > 0 ? { spreadPercent: bpsToPercent(markupBps) } : {}),
    },
    {
      organisationId: p.organisationId,
      customerId: customer.id,
      mode: p.mode,
      caller: callerOf(p),
    },
  ).catch((e: unknown) => refusal(e, d.engine.clock.now()));
  // Read back, so the answer is the stored quote (createdAt included), as GET returns it.
  const stored = (await engine.quotes.get(q.quoteId)) as StoredQuote & { createdAt: Date };
  return { stored, signer: q.eip712.signer };
}

export function registerQuotes(r: V1Router, d: QuotingDeps | null): void {
  r.op<QuoteBody>(
    "createQuote",
    { kind: "principal", scope: "quote", customerToken: true },
    async (c) => {
      if (!d) throw unavailable();
      const { stored, signer } = await quoteForCustomer(d, c);
      return { status: 201, body: quoteView(stored, "open", signer) };
    },
    // The engine reads the chain, the feeds and Redis: no transaction held meanwhile. A quote
    // repeated after a crash is harmless; it is a lock that must never repeat.
    { transaction: false },
  );

  r.op<unknown, { id: string }>(
    "getQuote",
    { kind: "principal", scope: "read", customerToken: true },
    async (c) => {
      const p = c.principal;
      const row = await c.db.quote.findFirst({
        where: {
          id: c.params.id,
          organisationId: p.organisationId,
          mode: p.mode,
          ...ownCustomer(p),
        },
      });
      if (!row) throw notFound("quote");
      const stored = (await new PrismaQuoteStore(c.db).get(row.id))!;
      const signer = d?.engine.signer.address ?? "0x0000000000000000000000000000000000000000";
      return {
        status: 200,
        body: quoteView(
          { ...stored, createdAt: row.createdAt },
          await quoteStatus(c.db, stored, c.now),
          signer,
        ),
      };
    },
  );

  r.op<
    unknown,
    Record<string, string>,
    {
      pair: (typeof PAIRS)[number];
      side: "sell_base" | "buy_base";
      usdcNotional: string;
      tenorSeconds: string;
    }
  >("getRates", { kind: "principal", scope: "read", customerToken: true }, async (c) => {
    if (!d) throw unavailable();
    const org = await c.db.organisation.findUniqueOrThrow({
      where: { id: c.principal.organisationId },
    });
    const q = c.query;
    const out = await indicativeRates(
      { ...d.engine, quotes: new PrismaQuoteStore(c.db) },
      {
        pair: q.pair,
        side: q.side,
        usdcNotional: BigInt(q.usdcNotional),
        tenorsSeconds: q.tenorSeconds.split(",").map(Number),
        tier: org.feeTier,
        markupBps: org.markupBps,
      },
    ).catch((e: unknown) => refusal(e, d.engine.clock.now()));
    return {
      status: 200,
      body: {
        pair: q.pair,
        side: q.side,
        usdcNotional: q.usdcNotional,
        spot: formatWad(out.spot),
        asOf: out.asOf.toISOString(),
        rates: out.rates.map((x) => ({
          tenorSeconds: x.tenorSeconds,
          rate: formatWad(x.rate),
          receiveAmount: x.receiveAmount.toString(),
          fee: x.fee.toString(),
          deposit: x.deposit.toString(),
        })),
      },
    };
  });
}
