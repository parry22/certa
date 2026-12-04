import type { CertaConfig } from "@certa/config";
import type { PrismaClient } from "@certa/db";

/** Pricing parameters that may change at runtime; every change is versioned and audited. */
export interface ModelParams {
  model: CertaConfig["pricing"]["model"];
  feeTiers: Record<string, number>;
}

export interface ParamsStore {
  current(): Promise<{ version: number; params: ModelParams }>;
  set(params: ModelParams, actor: string, reason: string): Promise<number>;
}

export function defaultParams(config: CertaConfig): ModelParams {
  return { model: config.pricing.model, feeTiers: config.fees.tiers };
}

/** Version 0 is the config default; changes start at 1. */
export class MemoryParamsStore implements ParamsStore {
  readonly history: { version: number; params: ModelParams; actor: string; reason: string }[] = [];
  constructor(private readonly base: ModelParams) {}
  async current() {
    const last = this.history.at(-1);
    return last
      ? { version: last.version, params: last.params }
      : { version: 0, params: this.base };
  }
  async set(params: ModelParams, actor: string, reason: string) {
    const version = this.history.length + 1;
    this.history.push({ version, params, actor, reason });
    return version;
  }
}

export class PrismaParamsStore implements ParamsStore {
  constructor(
    private readonly db: PrismaClient,
    private readonly base: ModelParams,
  ) {}
  async current() {
    const row = await this.db.pricingParamVersion.findFirst({ orderBy: { version: "desc" } });
    return row
      ? { version: row.version, params: row.params as unknown as ModelParams }
      : { version: 0, params: this.base };
  }
  async set(params: ModelParams, actor: string, reason: string) {
    return this.db.$transaction(async (tx) => {
      const before = await tx.pricingParamVersion.findFirst({ orderBy: { version: "desc" } });
      const row = await tx.pricingParamVersion.create({
        data: { params: params as object, actor, reason },
      });
      await tx.auditLog.create({
        data: {
          actor,
          action: "pricing.params.set",
          target: `pricing_param_version:${row.version}`,
          before: (before?.params ?? this.base) as object,
          after: params as object,
          reason,
        },
      });
      return row.version;
    });
  }
}

export interface StoredQuote {
  id: string;
  apiKeyHash: string;
  pair: string;
  side: string;
  customer: string;
  receiver: string;
  usdcNotional: bigint;
  deliverAmount: bigint;
  receiveAmount: bigint;
  rate: bigint;
  fee: bigint;
  partnerMarkup: bigint;
  deposit: bigint;
  maturity: Date;
  expiry: Date;
  nonce: bigint;
  partnerId: string;
  /** Window locks (2026-12-04): when drawdowns may start. Null or absent: a regular lock. */
  windowStart?: Date | null;
  components: Record<string, string | boolean | number>;
  paramsVersion: number;
  digest: string;
  signature: string;
  /** When it was priced, by the engine's clock (so createdAt and expiry share one clock). */
  createdAt?: Date;
  /** Phase 4 (/v1): the organisation, its customer and the mode. Absent from pricing-service quotes. */
  organisationId?: string | null;
  customerId?: string | null;
  mode?: string | null;
}

export interface QuoteStore {
  save(q: StoredQuote): Promise<void>;
  get(id: string): Promise<StoredQuote | null>;
}

export class MemoryQuoteStore implements QuoteStore {
  readonly quotes = new Map<string, StoredQuote>();
  async save(q: StoredQuote) {
    this.quotes.set(q.id, q);
  }
  async get(id: string) {
    return this.quotes.get(id) ?? null;
  }
}

export class PrismaQuoteStore implements QuoteStore {
  /** A client or a transaction client: /v1 saves the quote in its idempotent transaction. */
  constructor(private readonly db: Pick<PrismaClient, "quote">) {}
  async save(q: StoredQuote) {
    await this.db.quote.create({
      data: {
        ...q,
        usdcNotional: q.usdcNotional.toString(),
        deliverAmount: q.deliverAmount.toString(),
        receiveAmount: q.receiveAmount.toString(),
        rate: q.rate.toString(),
        fee: q.fee.toString(),
        partnerMarkup: q.partnerMarkup.toString(),
        deposit: q.deposit.toString(),
        nonce: q.nonce.toString(),
      },
    });
  }
  async get(id: string) {
    const r = await this.db.quote.findUnique({ where: { id } });
    if (!r) return null;
    const big = (d: { toFixed(): string }) => BigInt(d.toFixed());
    return {
      ...r,
      usdcNotional: big(r.usdcNotional),
      deliverAmount: big(r.deliverAmount),
      receiveAmount: big(r.receiveAmount),
      rate: big(r.rate),
      fee: big(r.fee),
      partnerMarkup: big(r.partnerMarkup),
      deposit: big(r.deposit),
      nonce: big(r.nonce),
      components: r.components as StoredQuote["components"],
    };
  }
}
