/**
 * Locks on /v1 (decision P3). A lock starts `pending` when a quote is accepted, becomes `active`
 * when the indexer sees LockCreated for the quote's nonce, and ends settled, cancelled or
 * defaulted from the chain's events (or `expired` if the quote ran out first).
 *
 * Execution: `unsigned` returns the transactions the customer's wallet signs; `managed` signs
 * them with the customer's WeaveOS-held testnet wallet (sandbox only). A second lock from the
 * same quote is impossible: `api_lock.quote_id` is unique and LockManager refuses a used nonce.
 *
 * Window locks (2026-12-04): a quote with a `windowStart` is created on WindowLockManager, and
 * settles, cancels and defaults through WindowSettlement. Those act on what is left after the
 * drawdowns (drawdowns.ts), so the amounts here are the mirror's remainder, not the quote's.
 */
import { encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { WAD, formatWad, parseWad } from "@certa/pricing-model";
import { MemoryQuoteStore, hashKey, pairIdOf, priceCancel, shiftedFeeds } from "@certa/quoting";
import {
  audit,
  lockData,
  quoteExpiry,
  rateMoveBps,
  sandboxToolsAllowed,
  type Db,
  type Principal,
  type SecretBox,
} from "@certa/platform";
import type { CertaConfig } from "@certa/config";
import type { ApiLock } from "@certa/db";
import { ApiError, notFound, wrongState } from "./errors.js";
import { page, pageArgs, type PageQuery } from "./pagination.js";
import { callerOf, customerOf, ownCustomer, refusal, type QuotingDeps } from "./quotes.js";
import type { V1Router } from "./router.js";
import { managedWalletsAllowed } from "./customers.js";

export const LOCK_ABI = parseAbi([
  "struct Quote { address customer; address receiver; bytes32 pairId; uint8 side; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 fee; uint256 partnerMarkup; uint256 deposit; uint64 maturity; uint64 expiry; uint256 nonce; bytes32 partnerId; }",
  "struct CancelQuote { uint256 lockId; uint256 cost; uint64 expiry; uint256 nonce; }",
  "function createLock(Quote q, bytes signature) returns (uint256)",
  "function cancelLock(uint256 lockId, CancelQuote c, bytes signature)",
  "function settle(uint256 lockId)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

/** WindowLockManager's createLock and WindowSettlement's drawdown (window locks, 2026-12-04). */
export const WINDOW_LOCK_ABI = parseAbi([
  "struct WindowQuote { address customer; address receiver; bytes32 pairId; uint8 side; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 fee; uint256 partnerMarkup; uint256 deposit; uint64 windowStart; uint64 maturity; uint64 expiry; uint256 nonce; bytes32 partnerId; }",
  "function createLock(WindowQuote q, bytes signature) returns (uint256)",
  "function drawdown(uint256 lockId, uint256 usdcAmount)",
  "struct Lock { address customer; address receiver; bytes32 pairId; uint8 side; uint8 status; uint64 createdAt; uint64 maturity; address deliverToken; address receiveToken; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
  "function getLock(uint256 lockId) view returns (Lock)",
]);

/** What is still to settle on a window lock, as WindowLockManager.getLock has it now. */
export interface WindowRemainder {
  usdcNotional: bigint;
  deliverAmount: bigint;
  receiveAmount: bigint;
  deposit: bigint;
  rate: bigint;
}

export interface TxCall {
  to: Address;
  data: Hex;
  description: string;
}

/** The chain as the lock routes need it; tests replace `send`. */
export interface LockChain {
  chainId: number;
  lockManager: Address;
  settlement: Address;
  usdc: Address;
  eurc: Address;
  /** Send the calls from the wallet of `privateKey`, in order, each confirmed before the next. */
  send(privateKey: Hex, calls: TxCall[]): Promise<Hex[]>;
  /** LockManager.quoteNonceUsed (or WindowLockManager's): whether a lock was already created from the quote. */
  quoteNonceUsed(nonce: bigint): Promise<boolean>;
  /** Window locks (2026-12-04), where deployed. */
  windowLockManager?: Address;
  windowSettlement?: Address;
  /** The chain's clock (latest block, unix seconds), for the window checks. */
  time?(): Promise<bigint>;
  /**
   * The remainder of a window lock read from the chain: the mirror can trail a drawdown
   * confirmed moments ago (the indexer has not seen it yet), so drawdowns size from this.
   */
  windowRemainder?(onchainId: bigint): Promise<WindowRemainder>;
  /**
   * The lock a mined transaction created: LockCreated for `nonce` in its receipt, and its
   * block's time. Null when the receipt has no such event. Optional: without it, a managed lock
   * stays `pending` until the indexer sees it.
   */
  lockCreatedIn?(tx: Hex, nonce: bigint): Promise<{ onchainId: bigint; confirmedAt: Date } | null>;
}

export interface LockDeps {
  env: string;
  chain: LockChain | null;
  secretBox: SecretBox;
  config: CertaConfig;
  /** The quote engine, which also prices cancellations (P6). */
  quoting: QuotingDeps | null;
  /** How long settle and cancel wait for a just-confirmed lock to be indexed (MIRROR_WAIT_MS). */
  mirrorWaitMs?: number;
}

type Execution = "unsigned" | "managed";

export type LockBody = { quoteId: string; execution?: Execution; reference?: string };

type QuoteRow = {
  id: string;
  pair: string;
  side: string;
  customer: string;
  receiver: string;
  usdcNotional: { toFixed(): string };
  deliverAmount: { toFixed(): string };
  receiveAmount: { toFixed(): string };
  rate: { toFixed(): string };
  fee: { toFixed(): string };
  partnerMarkup: { toFixed(): string };
  deposit: { toFixed(): string };
  maturity: Date;
  expiry: Date;
  nonce: { toFixed(): string };
  partnerId: string;
  signature: string;
  /** Window locks: when drawdowns may start. Null on a regular quote. */
  windowStart?: Date | null;
};

/** What the lock routes read of the mirror row. */
type MirrorAmounts = {
  onchainId: { toFixed(): string };
  kind: string;
  usdcNotional: { toFixed(): string };
  deliverAmount: { toFixed(): string };
  receiveAmount: { toFixed(): string };
  deposit: { toFixed(): string };
};

/**
 * The amounts still to settle: the quote's for a regular lock, the mirror's remainder (what
 * WindowLockManager.getLock returns after the drawdowns) for a window lock.
 */
export function outstanding<Q extends QuoteRow>(q: Q, m: MirrorAmounts | null): Q {
  if (!m || m.kind !== "window") return q;
  return {
    ...q,
    usdcNotional: m.usdcNotional,
    deliverAmount: m.deliverAmount,
    receiveAmount: m.receiveAmount,
    deposit: m.deposit,
  };
}

const windowOff = () =>
  new ApiError(
    503,
    "UNAVAILABLE",
    "Window locks are not available in this environment yet: no WindowLockManager is configured.",
  );

const big = (d: { toFixed(): string }) => BigInt(d.toFixed());

/** The public Lock object (shared with the lock.* webhook events). */
export const lockView = lockData;

/** The lock, its quote and its mirror row, in this organisation and mode, or 404. */
export async function loadLock(db: Db, p: Principal, id: string) {
  const a = await db.apiLock.findFirst({
    where: { id, organisationId: p.organisationId, mode: p.mode, ...ownCustomer(p) },
  });
  if (!a) throw notFound("lock");
  const q = await db.quote.findUniqueOrThrow({ where: { id: a.quoteId } });
  const m = a.lockId ? await db.lock.findUnique({ where: { id: a.lockId } }) : null;
  return { a, q, m };
}

const chainOff = () =>
  new ApiError(
    503,
    "UNAVAILABLE",
    "Locks are not available in this environment yet: the contracts are not configured.",
  );

/** The token the customer delivers: USDC when selling the base (USDC), else the quote token. */
const deliverToken = (chain: LockChain, side: string) =>
  side === "sell_base" ? chain.usdc : chain.eurc;

export function createLockCalls(chain: LockChain, q: QuoteRow): TxCall[] {
  const upfront = big(q.deposit) + big(q.fee) + big(q.partnerMarkup);
  if (q.windowStart) {
    const wlm = chain.windowLockManager;
    if (!wlm) throw windowOff();
    return [
      {
        to: chain.usdc,
        data: encodeFunctionData({
          abi: LOCK_ABI,
          functionName: "approve",
          args: [wlm, upfront],
        }),
        description: `Approve WindowLockManager to take the deposit and fee: ${upfront} USDC minor units.`,
      },
      {
        to: wlm,
        data: encodeFunctionData({
          abi: WINDOW_LOCK_ABI,
          functionName: "createLock",
          args: [
            {
              customer: q.customer as Address,
              receiver: q.receiver as Address,
              pairId: pairIdOf(q.pair),
              side: q.side === "sell_base" ? 0 : 1,
              deliverAmount: big(q.deliverAmount),
              receiveAmount: big(q.receiveAmount),
              rate: big(q.rate),
              fee: big(q.fee),
              partnerMarkup: big(q.partnerMarkup),
              deposit: big(q.deposit),
              windowStart: BigInt(Math.floor(q.windowStart.getTime() / 1000)),
              maturity: BigInt(Math.floor(q.maturity.getTime() / 1000)),
              expiry: BigInt(Math.floor(q.expiry.getTime() / 1000)),
              nonce: big(q.nonce),
              partnerId: q.partnerId as Hex,
            },
            q.signature as Hex,
          ],
        }),
        description:
          "Create the window lock with the signed quote (before the quote expires). Draw down from its window start; the rest settles at maturity.",
      },
    ];
  }
  return [
    {
      to: chain.usdc,
      data: encodeFunctionData({
        abi: LOCK_ABI,
        functionName: "approve",
        args: [chain.lockManager, upfront],
      }),
      description: `Approve LockManager to take the deposit and fee: ${upfront} USDC minor units.`,
    },
    {
      to: chain.lockManager,
      data: encodeFunctionData({
        abi: LOCK_ABI,
        functionName: "createLock",
        args: [
          {
            customer: q.customer as Address,
            receiver: q.receiver as Address,
            pairId: pairIdOf(q.pair),
            side: q.side === "sell_base" ? 0 : 1,
            deliverAmount: big(q.deliverAmount),
            receiveAmount: big(q.receiveAmount),
            rate: big(q.rate),
            fee: big(q.fee),
            partnerMarkup: big(q.partnerMarkup),
            deposit: big(q.deposit),
            maturity: BigInt(Math.floor(q.maturity.getTime() / 1000)),
            expiry: BigInt(Math.floor(q.expiry.getTime() / 1000)),
            nonce: big(q.nonce),
            partnerId: q.partnerId as Hex,
          },
          q.signature as Hex,
        ],
      }),
      description: "Create the lock with the signed quote (before the quote expires).",
    },
  ];
}

/**
 * Approve and settle. `q` carries the amounts still to deliver (outstanding()); a window lock
 * settles its remainder through WindowSettlement.
 */
export function settleCalls(
  chain: LockChain,
  q: QuoteRow,
  onchainId: bigint,
  window = false,
): TxCall[] {
  const token = deliverToken(chain, q.side);
  const settlement = window ? chain.windowSettlement : chain.settlement;
  if (!settlement) throw windowOff();
  const name = window ? "WindowSettlement" : "Settlement";
  return [
    {
      to: token,
      data: encodeFunctionData({
        abi: LOCK_ABI,
        functionName: "approve",
        args: [settlement, big(q.deliverAmount)],
      }),
      description: `Approve ${name} to take the delivery: ${q.deliverAmount.toFixed()} minor units.`,
    },
    {
      to: settlement,
      data: encodeFunctionData({ abi: LOCK_ABI, functionName: "settle", args: [onchainId] }),
      description: "Settle: deliver, receive the locked amount and get the deposit back.",
    },
  ];
}

/** Send for a managed wallet; a refusal by the chain is the caller's to fix (funds, allowance). */
export async function sendManaged(chain: LockChain, key: Hex, calls: TxCall[]): Promise<Hex[]> {
  try {
    return await chain.send(key, calls);
  } catch (e) {
    const why =
      e && typeof e === "object" && "shortMessage" in e
        ? String(e.shortMessage)
        : e instanceof Error
          ? e.message.replace(/https?:\/\/\S+/g, "<rpc>")
          : String(e);
    throw new ApiError(
      422,
      "TRANSACTION_FAILED",
      `The chain refused the transaction: ${why}. Check the wallet holds enough USDC for gas and the amounts.`,
      "execution",
    );
  }
}

/**
 * The lock in the last submitted transaction's receipt, or null (no reader, no event, or the
 * read failed: the indexer still links the lock, as before the fast path).
 */
async function confirmFromReceipt(
  chain: LockChain,
  submitted: Hex[],
  nonce: bigint,
  log: { warn(o: object, msg: string): void },
): Promise<{ onchainId: bigint; confirmedAt: Date } | null> {
  const last = submitted[submitted.length - 1];
  if (!chain.lockCreatedIn || !last) return null;
  try {
    return await chain.lockCreatedIn(last, nonce);
  } catch (e) {
    log.warn(
      { tx: last, error: e instanceof Error ? e.message : String(e) },
      "receipt read failed",
    );
    return null;
  }
}

/**
 * An active lock the indexer has not mirrored yet (confirmed from a managed receipt) has no
 * on-chain id here, so the routes that need one ask the caller to retry shortly.
 */
export function notMirroredYet(): ApiError {
  return new ApiError(
    409,
    "WRONG_STATE",
    "This lock is confirmed on-chain and is being indexed; try again in a few seconds.",
    null,
    undefined,
    { "retry-after": "5" },
  );
}

const noLog = { warn: () => {} };

/** How long a route waits for the indexer to mirror a lock confirmed from its receipt. */
export const MIRROR_WAIT_MS = 25_000;

type MirrorRow = NonNullable<Awaited<ReturnType<typeof loadLock>>["m"]>;

/**
 * The lock's mirror row; for a lock confirmed from its managed receipt but not indexed yet,
 * waited for up to `waitMs` (the indexer polls every few seconds; 15 in the hosted sandbox), so
 * a client that acts as soon as the lock is active (settle, cancel, time travel) does not have
 * to retry. Still missing after that: 409, try again.
 */
export async function mirrorFor(
  db: Db,
  a: { id: string },
  m: MirrorRow | null,
  waitMs = MIRROR_WAIT_MS,
  pollMs = 500,
): Promise<MirrorRow> {
  if (m) return m;
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, end - Date.now()))));
    const row = await db.apiLock.findUnique({ where: { id: a.id }, select: { lockId: true } });
    if (row?.lockId) {
      const found = await db.lock.findUnique({ where: { id: row.lockId } });
      if (found) return found;
    }
  }
  throw notMirroredYet();
}

const txView = (chainId: number, calls: TxCall[]) =>
  calls.map((c) => ({ chainId, to: c.to, data: c.data, value: "0", description: c.description }));

/** The managed wallet's key, after checking managed execution is allowed for this quote. */
export async function managedKey(
  db: Db,
  d: LockDeps,
  p: Principal,
  customerId: string,
  wallet: string,
): Promise<Hex> {
  if (!managedWalletsAllowed(d.env)) {
    throw new ApiError(
      422,
      "NOT_AVAILABLE_IN_MODE",
      "Managed execution is a sandbox feature (sk_test_ keys only). Use execution: unsigned.",
      "execution",
    );
  }
  const c = await customerOf(db, p, customerId);
  if (!c.managedWallet || !c.managedKeyCipher || c.managedWallet !== wallet) {
    throw new ApiError(
      422,
      "INVALID_REQUEST",
      "Managed execution needs the quote to be for the customer's WeaveOS-held wallet.",
      "execution",
    );
  }
  return d.secretBox.open(c.managedKeyCipher) as Hex;
}

/**
 * The lock a managed retry finds already recorded for its quote, completed with what the retry
 * asks for; null when the row is not one a retry may claim. Two rows qualify:
 * - a managed lock with the same reference (an earlier attempt committed; its answer was lost);
 * - the indexer's own row (`unsigned`, no reference, nothing submitted): the first attempt sent
 *   the lock, its database step failed, and the indexer linked the lock before the retry came.
 *   The retry turns it back into what the first attempt asked for: managed, with its reference.
 */
async function managedRetry(db: Db, a: ApiLock, reference: string | null): Promise<ApiLock | null> {
  if (a.execution === "managed") {
    return reference === null || a.reference === reference ? a : null;
  }
  const linkedByIndexer =
    a.execution === "unsigned" && a.reference === null && a.submittedTxs.length === 0;
  if (!linkedByIndexer) return null;
  // Only while the row is as the indexer left it: a concurrent retry may have claimed it.
  const { count } = await db.apiLock.updateMany({
    where: { id: a.id, execution: "unsigned", reference: null },
    data: { execution: "managed", reference },
  });
  const row = await db.apiLock.findUniqueOrThrow({ where: { id: a.id } });
  if (count === 1) return row;
  return row.execution === "managed" && row.reference === reference ? row : null;
}

/**
 * POST /v1/locks: accept a quote of the principal's organisation. Managed execution sends
 * inside the caller's transaction (the router's, or a hedge rule run's), so the lock row and
 * whatever records it commit together. Hedge rules lock through this too.
 */
export async function acceptQuote(
  d: LockDeps,
  c: {
    db: Db;
    principal: Principal;
    body: LockBody;
    now: Date;
    /** Where a failed receipt read is logged (the request's logger, or the runner's). */
    log?: { warn(o: object, msg: string): void };
  },
): Promise<{ status: 200 | 201; body: ReturnType<typeof lockView> & Record<string, unknown> }> {
  if (!d.chain) throw chainOff();
  const chain = d.chain;
  const p = c.principal;
  const execution = c.body.execution ?? "unsigned";
  const q = await c.db.quote.findFirst({
    where: {
      id: c.body.quoteId,
      organisationId: p.organisationId,
      mode: p.mode,
      ...ownCustomer(p),
    },
  });
  if (!q || !q.customerId) throw notFound("quote");
  // Managed execution sends from WeaveOS's key inside this transaction, so the lock row and
  // its idempotent answer commit together (decision P4: locks run in one transaction with
  // their idempotency record). If the database step fails after the send, both roll back
  // and the router frees the Idempotency-Key. The chain refuses a second lock for the same
  // nonce, but the retry must not send again, and must still record the lock that is on
  // the chain (the indexer links it to this row by the quote's nonce). LockManager's nonce
  // tells: when it is used, this request already sent, so it records without sending, and
  // the quote's expiry no longer matters (the lock was created before it).
  const alreadyOnChain = execution === "managed" && (await chain.quoteNonceUsed(big(q.nonce)));
  if (!alreadyOnChain && (await quoteExpiry(c.db, q)) <= c.now) {
    throw new ApiError(422, "QUOTE_EXPIRED", "That quote has expired. Get a new one.", "quoteId");
  }
  const customer = await customerOf(c.db, p, q.customerId);
  if (customer.kybStatus !== "approved") {
    throw new ApiError(
      422,
      "KYB_REQUIRED",
      "This customer's business checks are not approved, so they cannot lock.",
      "quoteId",
    );
  }
  const existing = await c.db.apiLock.findUnique({ where: { quoteId: q.id } });
  if (existing) {
    // A managed retry whose first attempt reached the chain but not the database: the
    // indexer may already have linked the on-chain lock to the quote, as an `unsigned`
    // lock without the partner's reference. The caller that made the quote gets that lock
    // back, completed with what it asked for; anyone else, or anything else, is refused.
    const sameCaller = alreadyOnChain && q.apiKeyHash === hashKey(callerOf(p));
    // The same checks as a first request: managed execution allowed, the managed wallet.
    if (sameCaller) await managedKey(c.db, d, p, customer.id, q.customer);
    const retry = sameCaller ? await managedRetry(c.db, existing, c.body.reference ?? null) : null;
    if (!retry) {
      throw new ApiError(409, "QUOTE_USED", "That quote was already accepted.", "quoteId");
    }
    const m = retry.lockId ? await c.db.lock.findUnique({ where: { id: retry.lockId } }) : null;
    await audit(c.db, p, "lock.requested", `api_lock:${retry.id}`, {
      before: { execution: existing.execution, reference: existing.reference },
      after: {
        quoteId: q.id,
        execution: retry.execution,
        reference: retry.reference,
        submitted: [],
        alreadyOnChain,
        alreadyRecorded: true,
      },
    });
    return {
      status: 200,
      body: {
        ...lockView(retry, q, m, chain.chainId),
        transactions: [],
        submitted: retry.submittedTxs,
      },
    };
  }
  const key =
    execution === "managed" ? await managedKey(c.db, d, p, customer.id, q.customer) : null;
  const a = await c.db.apiLock.create({
    data: {
      organisationId: p.organisationId,
      mode: p.mode,
      quoteId: q.id,
      customerId: customer.id,
      // The partner's own label: stored and returned, never put in a transaction.
      reference: c.body.reference ?? null,
      usdcNotional: q.usdcNotional,
      maturity: q.maturity,
      execution,
      status: "pending",
      createdAt: c.now,
    },
  });
  const calls = createLockCalls(chain, q);
  let submitted: Hex[] = [];
  let row: ApiLock = a;
  if (key && !alreadyOnChain) {
    submitted = await sendManaged(chain, key, calls);
    // The fast path: the send waited for the receipts, so the chain has the lock now. Mark
    // it active from the receipt instead of waiting for the indexer's next poll (15 s in the
    // hosted sandbox). The indexer links the mirror row later and keeps this confirmedAt.
    const confirmed = await confirmFromReceipt(chain, submitted, big(q.nonce), c.log ?? noLog);
    row = await c.db.apiLock.update({
      where: { id: a.id },
      data: {
        submittedTxs: submitted,
        ...(confirmed ? { status: "active", confirmedAt: confirmed.confirmedAt } : {}),
      },
    });
  }
  await audit(c.db, p, "lock.requested", `api_lock:${a.id}`, {
    after: {
      quoteId: q.id,
      execution,
      reference: a.reference,
      submitted,
      // A retry after the first attempt's database step failed: nothing sent this time.
      ...(alreadyOnChain ? { alreadyOnChain } : {}),
    },
  });
  return {
    status: 201,
    body: {
      ...lockView(row, q, null, chain.chainId),
      transactions: key ? [] : txView(chain.chainId, calls),
      submitted,
    },
  };
}

export function registerLocks(r: V1Router, d: LockDeps): void {
  r.op<LockBody>("createLock", { kind: "principal", scope: "lock", customerToken: true }, (c) =>
    acceptQuote(d, { ...c, log: c.req.log }),
  );

  r.op<
    unknown,
    Record<string, string>,
    PageQuery & {
      status?: string;
      customerId?: string;
      reference?: string;
      maturityFrom?: string;
      maturityTo?: string;
    }
  >("listLocks", { kind: "principal", scope: "read" }, async (c) => {
    const p = c.principal;
    const q = c.query;
    const scope = {
      organisationId: p.organisationId,
      mode: p.mode,
      ...(q.status ? { status: q.status } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.reference ? { reference: q.reference } : {}),
      ...(q.maturityFrom || q.maturityTo
        ? {
            maturity: {
              ...(q.maturityFrom ? { gte: new Date(q.maturityFrom) } : {}),
              ...(q.maturityTo ? { lte: new Date(q.maturityTo) } : {}),
            },
          }
        : {}),
    };
    const args = await pageArgs(q, (id) =>
      c.db.apiLock.findFirst({ where: { id, ...scope }, select: { id: true, createdAt: true } }),
    );
    const rows = await c.db.apiLock.findMany({ ...args, where: { ...scope, ...args.where } });
    const quotes = new Map(
      (await c.db.quote.findMany({ where: { id: { in: rows.map((x) => x.quoteId) } } })).map(
        (x) => [x.id, x],
      ),
    );
    const linked = rows.flatMap((x) => (x.lockId ? [x.lockId] : []));
    const mirrors = new Map(
      (await c.db.lock.findMany({ where: { id: { in: linked } } })).map((x) => [x.id, x]),
    );
    const chainId = d.chain?.chainId ?? d.config.chain.id;
    return {
      status: 200,
      body: page(rows, q, (x) =>
        lockView(
          x,
          quotes.get(x.quoteId)!,
          x.lockId ? (mirrors.get(x.lockId) ?? null) : null,
          chainId,
        ),
      ),
    };
  });

  r.op<unknown, { id: string }>(
    "getLock",
    { kind: "principal", scope: "read", customerToken: true },
    async (c) => {
      const { a, q, m } = await loadLock(c.db, c.principal, c.params.id);
      return { status: 200, body: lockView(a, q, m, d.chain?.chainId ?? d.config.chain.id) };
    },
  );

  r.op<unknown, { id: string }, { marketRate: string }>(
    "previewSettlement",
    { kind: "principal", scope: "read" },
    async (c) => {
      const { a, q, m } = await loadLock(c.db, c.principal, c.params.id);
      const market = parseWad(c.query.marketRate);
      if (market === 0n) {
        throw new ApiError(400, "INVALID_REQUEST", "marketRate must be above zero.", "marketRate");
      }
      // A window lock: what is left to settle after its drawdowns.
      return { status: 200, body: settlementPreview(a.id, outstanding(q, m), market) };
    },
  );

  r.op<{ execution?: Execution }, { id: string }>(
    "settleLock",
    { kind: "principal", scope: "lock" },
    async (c) => {
      if (!d.chain) throw chainOff();
      const chain = d.chain;
      const p = c.principal;
      const { a, q, m: mirror } = await loadLock(c.db, p, c.params.id);
      if (a.status !== "active") {
        throw wrongState(`Only an active lock can be settled; this one is ${a.status}.`);
      }
      const m = await mirrorFor(c.db, a, mirror, d.mirrorWaitMs);
      // The lock's maturity, not the quote's: the sandbox can move it (time travel).
      if (c.now < a.maturity) {
        throw wrongState(`This lock matures at ${a.maturity.toISOString()}; settle from then.`);
      }
      const execution = c.body.execution ?? "unsigned";
      const calls = settleCalls(chain, outstanding(q, m), big(m.onchainId), m.kind === "window");
      let submitted: Hex[] = [];
      if (execution === "managed") {
        const key = await managedKey(c.db, d, p, a.customerId, q.customer);
        submitted = await sendManaged(chain, key, calls);
        await c.db.apiLock.update({
          where: { id: a.id },
          data: { submittedTxs: [...a.submittedTxs, ...submitted] },
        });
      }
      await audit(c.db, p, "lock.settle_requested", `api_lock:${a.id}`, {
        after: { execution, submitted },
      });
      return {
        status: 200,
        body: {
          ...lockView(a, q, m, chain.chainId),
          transactions: execution === "managed" ? [] : txView(chain.chainId, calls),
          submitted,
        },
      };
    },
  );
}

export function registerCancel(r: V1Router, d: LockDeps): void {
  r.op<{ execution?: Execution; previewOnly?: boolean; maxCost?: string }, { id: string }>(
    "cancelLock",
    { kind: "principal", scope: "lock" },
    async (c) => {
      if (!d.chain || !d.quoting) throw chainOff();
      const chain = d.chain;
      const p = c.principal;
      const { a, q, m: mirror } = await loadLock(c.db, p, c.params.id);
      if (a.status !== "active") {
        throw wrongState(`Only an active lock can be cancelled; this one is ${a.status}.`);
      }
      const m = await mirrorFor(c.db, a, mirror, d.mirrorWaitMs);
      // A sandbox rate move (decision X8) moves the market this organisation is marked at.
      const moveBps = sandboxToolsAllowed(d.env)
        ? await rateMoveBps(c.db, p.organisationId, c.now)
        : 0;
      const engine = d.quoting.engine;
      // A window lock cancels its remainder on WindowLockManager, signed under its domain.
      const window = m.kind === "window";
      const manager = window ? chain.windowLockManager : chain.lockManager;
      const cancelSigner = window ? d.quoting.windowCancelSigner : engine.signer;
      if (!manager || !cancelSigner) throw windowOff();
      const left = outstanding(q, m);
      const price = await priceCancel(
        {
          ...engine,
          // The quote signer stays (unused here); signCancel is the right domain's.
          signer: { ...engine.signer, signCancel: cancelSigner.signCancel },
          priceFeeds: shiftedFeeds(engine.priceFeeds, moveBps),
          quotes: new MemoryQuoteStore(),
        },
        {
          onchainId: big(m.onchainId),
          pair: q.pair as "USDC/EURC",
          side: q.side as "sell_base" | "buy_base",
          deliverAmount: big(left.deliverAmount),
          receiveAmount: big(left.receiveAmount),
          usdcNotional: big(left.usdcNotional),
          deposit: big(left.deposit),
          maturity: a.maturity,
          status: a.status,
        },
      ).catch(refusal);
      // Each call prices again: the client bounds what it accepts with the previewed cost.
      if (c.body.maxCost !== undefined && price.cost > BigInt(c.body.maxCost)) {
        throw new ApiError(
          422,
          "PRICE_MOVED",
          `The early exit now costs ${price.cost} USDC minor units, above your maxCost of ${c.body.maxCost}. Nothing was signed or sent: preview again and confirm with the new cost.`,
          "maxCost",
          { cost: price.cost.toString(), maxCost: c.body.maxCost },
        );
      }
      const body = {
        lockId: a.id,
        cost: price.cost.toString(),
        refund: price.refund.toString(),
        extraDue: price.fromCustomer.toString(),
        expiresAt: price.expiry.toISOString(),
      };
      if (c.body.previewOnly) {
        return { status: 200, body: { ...body, transactions: [], submitted: [] } };
      }
      const calls: TxCall[] = [];
      if (price.fromCustomer > 0n) {
        calls.push({
          to: chain.usdc,
          data: encodeFunctionData({
            abi: LOCK_ABI,
            functionName: "approve",
            args: [manager, price.fromCustomer],
          }),
          description: `Approve ${window ? "WindowLockManager" : "LockManager"} to take what the deposit does not cover: ${price.fromCustomer} USDC minor units.`,
        });
      }
      calls.push({
        to: manager,
        data: encodeFunctionData({
          abi: LOCK_ABI,
          functionName: "cancelLock",
          args: [
            price.lockId,
            {
              lockId: price.message.lockId,
              cost: price.message.cost,
              expiry: price.message.expiry,
              nonce: price.message.nonce,
            },
            price.signature,
          ],
        }),
        description: "Cancel the lock at the signed cost (within 30 seconds).",
      });
      const execution = c.body.execution ?? "unsigned";
      let submitted: Hex[] = [];
      if (execution === "managed") {
        const key = await managedKey(c.db, d, p, a.customerId, q.customer);
        submitted = await sendManaged(chain, key, calls);
        await c.db.apiLock.update({
          where: { id: a.id },
          data: { submittedTxs: [...a.submittedTxs, ...submitted] },
        });
      }
      await audit(c.db, p, "lock.cancel_requested", `api_lock:${a.id}`, {
        after: { ...body, execution, nonce: price.nonce.toString(), submitted },
      });
      return {
        status: 200,
        body: {
          ...body,
          transactions: execution === "managed" ? [] : txView(chain.chainId, calls),
          submitted,
        },
      };
    },
  );
}

/**
 * GET /v1/limits. The per-lock and per-customer limits are RiskManager's (mirrored in config);
 * a customer's open notional is summed over all its wallets from the lock mirror, so the
 * figure is conservative (the chain counts each address on its own). A partner has no
 * aggregate cap of its own: its remaining is the per-lock limit.
 */
export function registerLimits(r: V1Router, d: LockDeps): void {
  r.op<unknown, Record<string, string>, { customerId?: string }>(
    "getLimits",
    { kind: "principal", scope: "read" },
    async (c) => {
      const p = c.principal;
      const risk = d.config.risk;
      const perLock = BigInt(risk.maxPerLockUsdcMinor);
      const sum = (rows: Array<{ usdcNotional: { toFixed(): string } }>) =>
        rows.reduce((t, x) => t + big(x.usdcNotional), 0n);
      if (c.query.customerId) {
        const customer = await customerOf(c.db, p, c.query.customerId);
        const wallets = [
          ...customer.wallets,
          ...(customer.managedWallet ? [customer.managedWallet] : []),
        ];
        const open = sum(
          await c.db.lock.findMany({
            where: { status: "active", customer: { in: wallets } },
            select: { usdcNotional: true },
          }),
        );
        const left = BigInt(risk.maxPerCustomerUsdcMinor) - open;
        const remaining = left < 0n ? 0n : left < perLock ? left : perLock;
        return {
          status: 200,
          body: {
            scope: "customer",
            customerId: customer.id,
            perLock: perLock.toString(),
            remaining: remaining.toString(),
            open: open.toString(),
          },
        };
      }
      const open = sum(
        await c.db.apiLock.findMany({
          where: { organisationId: p.organisationId, mode: p.mode, status: "active" },
          select: { usdcNotional: true },
        }),
      );
      return {
        status: 200,
        body: {
          scope: "partner",
          customerId: null,
          perLock: perLock.toString(),
          remaining: perLock.toString(),
          open: open.toString(),
        },
      };
    },
  );
}

/**
 * What settling pays against a market rate (roadmap #4). EURC per USDC; amounts in minor units
 * of the received token. valueAtMarket is rounded down: what the market would pay, no more.
 */
export function settlementPreview(lockId: string, q: QuoteRow, market: bigint) {
  const deliver = big(q.deliverAmount);
  const receive = big(q.receiveAmount);
  const value = q.side === "sell_base" ? (deliver * market) / WAD : (deliver * WAD) / market;
  return {
    lockId,
    deliverAmount: deliver.toString(),
    receiveAmount: receive.toString(),
    lockedRate: formatWad(big(q.rate)),
    marketRate: formatWad(market),
    valueAtMarket: value.toString(),
    gainVsMarket: (receive - value).toString(),
  };
}
