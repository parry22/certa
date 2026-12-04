/**
 * The public Lock object, and the link from the chain to it. The indexer calls
 * `linkLockChange` inside the transaction that mirrors a LockManager event, so the /v1 lock's
 * status and its webhook event (outbox) commit together with the mirror row, or not at all.
 */
import { formatWad } from "@certa/pricing-model";
import type { Db } from "./auth.js";
import { emit, type EventType } from "./events.js";
import type { Mode } from "./keys.js";

type Dec = { toFixed(): string };

export type ApiLockRow = {
  id: string;
  mode: string;
  status: string;
  quoteId: string;
  customerId: string;
  /** The partner's own label (off-chain only). */
  reference: string | null;
  createdAt: Date;
  /** When the chain confirmed the lock; rows read without it count as not yet confirmed. */
  confirmedAt?: Date | null;
};

export type LockQuoteRow = {
  pair: string;
  side: string;
  customer: string;
  receiver: string;
  usdcNotional: Dec;
  deliverAmount: Dec;
  receiveAmount: Dec;
  rate: Dec;
  fee: Dec;
  partnerMarkup: Dec;
  deposit: Dec;
  maturity: Date;
};

export type LockMirrorRow = {
  chainId: number;
  onchainId: Dec;
  /** The chain's maturity: the quote's, unless the sandbox moved it (time travel). */
  maturity: Date;
  openedAt: Date;
  closedAt: Date | null;
  createTx: string;
  closeTx: string | null;
};

/** The Lock object of the API: the response body and the data of every lock.* event. */
export function lockData(a: ApiLockRow, q: LockQuoteRow, m: LockMirrorRow | null, chainId: number) {
  return {
    id: a.id,
    mode: a.mode,
    status: a.status,
    quoteId: a.quoteId,
    customerId: a.customerId,
    reference: a.reference,
    pair: q.pair,
    side: q.side,
    wallet: q.customer,
    receiver: q.receiver,
    usdcNotional: q.usdcNotional.toFixed(),
    deliverAmount: q.deliverAmount.toFixed(),
    receiveAmount: q.receiveAmount.toFixed(),
    rate: formatWad(BigInt(q.rate.toFixed())),
    fee: q.fee.toFixed(),
    partnerMarkup: q.partnerMarkup.toFixed(),
    deposit: q.deposit.toFixed(),
    maturity: (m?.maturity ?? q.maturity).toISOString(),
    createdAt: a.createdAt.toISOString(),
    openedAt: m?.openedAt.toISOString() ?? null,
    // From a managed lock's receipt, the API knows this before the indexer mirrors the lock.
    confirmedAt: (a.confirmedAt ?? m?.openedAt)?.toISOString() ?? null,
    closedAt: m?.closedAt?.toISOString() ?? null,
    chain: {
      chainId: m?.chainId ?? chainId,
      lockId: m ? m.onchainId.toFixed() : null,
      createTx: m?.createTx ?? null,
      closeTx: m?.closeTx ?? null,
    },
  };
}

export type LockChange =
  /** LockCreated: the mirror row and the quote nonce it carried. */
  | { kind: "created"; mirrorId: string; quoteNonce: bigint }
  /** LockCancelled or LockClosed. */
  | { kind: "closed"; mirrorId: string; status: "settled" | "cancelled" | "defaulted" }
  /** MaturityAdvanced (sandbox time travel): the mirror row already has the new maturity. */
  | { kind: "maturity"; mirrorId: string };

const EVENT_OF: Record<"settled" | "cancelled" | "defaulted", EventType> = {
  settled: "lock.settled",
  cancelled: "lock.cancelled",
  defaulted: "lock.defaulted",
};

/**
 * Bring the /v1 lock in step with a mirrored chain event and queue its webhook. Locks whose
 * quote did not come from /v1 (the pricing service's own quotes) are left alone. A customer may
 * submit a /v1 quote straight to the chain without POST /v1/locks: the lock is then created
 * here, so it is never missing from the API.
 */
export async function linkLockChange(
  tx: Db,
  change: LockChange,
  now: Date,
): Promise<string | null> {
  const m = await tx.lock.findUniqueOrThrow({ where: { id: change.mirrorId } });
  if (change.kind === "created") {
    const q = await tx.quote.findFirst({ where: { nonce: change.quoteNonce.toString() } });
    if (!q || !q.organisationId || !q.customerId || !q.mode) return null;
    const existing = await tx.apiLock.findUnique({ where: { quoteId: q.id } });
    const a = existing
      ? await tx.apiLock.update({
          where: { id: existing.id },
          // The API may have confirmed it first, from the receipt of a lock it sent (managed).
          data: {
            status: "active",
            lockId: m.id,
            confirmedAt: existing.confirmedAt ?? m.openedAt,
          },
        })
      : await tx.apiLock.create({
          data: {
            organisationId: q.organisationId,
            mode: q.mode,
            quoteId: q.id,
            customerId: q.customerId,
            usdcNotional: q.usdcNotional,
            maturity: q.maturity,
            execution: "unsigned",
            status: "active",
            lockId: m.id,
            confirmedAt: m.openedAt,
            createdAt: now,
          },
        });
    await emit(
      tx,
      {
        organisationId: a.organisationId,
        mode: a.mode as Mode,
        type: "lock.created",
        data: lockData(a, q, m, m.chainId),
      },
      now,
    );
    return a.id;
  }
  const existing = await tx.apiLock.findUnique({ where: { lockId: m.id } });
  if (change.kind === "maturity") {
    // No webhook: the keeper's settlement or default that follows sends one.
    if (!existing) return null;
    await tx.apiLock.update({ where: { id: existing.id }, data: { maturity: m.maturity } });
    return existing.id;
  }
  // cancelLock emits both LockClosed and LockCancelled: one status change, one webhook.
  if (!existing || existing.status === change.status) return null;
  const a = await tx.apiLock.update({
    where: { id: existing.id },
    data: { status: change.status },
  });
  const q = await tx.quote.findUniqueOrThrow({ where: { id: a.quoteId } });
  await emit(
    tx,
    {
      organisationId: a.organisationId,
      mode: a.mode as Mode,
      type: EVENT_OF[change.status],
      data: lockData(a, q, m, m.chainId),
    },
    now,
  );
  return a.id;
}
