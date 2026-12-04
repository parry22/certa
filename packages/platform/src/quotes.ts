/** The public Quote object: the GET /v1/quotes/{id} body and the data of quote.expired. */
import { formatWad } from "@certa/pricing-model";

type Amount = bigint | { toFixed(): string };
const str = (x: Amount) => (typeof x === "bigint" ? x.toString() : x.toFixed());

export type QuoteRow = {
  id: string;
  mode?: string | null;
  pair: string;
  side: string;
  customerId?: string | null;
  customer: string;
  receiver: string;
  usdcNotional: Amount;
  deliverAmount: Amount;
  receiveAmount: Amount;
  rate: Amount;
  fee: Amount;
  partnerMarkup: Amount;
  deposit: Amount;
  maturity: Date;
  expiry: Date;
  createdAt?: Date;
  digest: string;
  signature: string;
  /** Window locks (2026-12-04): when drawdowns may start. */
  windowStart?: Date | null;
};

export type QuoteStatus = "open" | "used" | "expired";

export function quoteData(q: QuoteRow, status: QuoteStatus, signer: string) {
  return {
    id: q.id,
    mode: q.mode ?? "test",
    pair: q.pair,
    side: q.side,
    customerId: q.customerId!,
    wallet: q.customer,
    receiver: q.receiver,
    usdcNotional: str(q.usdcNotional),
    deliverAmount: str(q.deliverAmount),
    receiveAmount: str(q.receiveAmount),
    rate: formatWad(BigInt(str(q.rate))),
    fee: str(q.fee),
    partnerMarkup: str(q.partnerMarkup),
    deposit: str(q.deposit),
    maturity: q.maturity.toISOString(),
    /** Window locks: drawdowns allowed from then until maturity; null on a regular quote. */
    windowStart: q.windowStart?.toISOString() ?? null,
    expiresAt: q.expiry.toISOString(),
    createdAt: (q.createdAt ?? q.expiry).toISOString(),
    status,
    signature: { digest: q.digest, signature: q.signature, signer },
  };
}
