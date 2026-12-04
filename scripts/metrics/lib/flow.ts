/**
 * The lock lifecycle as the metrics drive it: a customer for the wallet, a quote, a lock signed
 * by the wallet (`unsigned` execution), time travel, and the checks on the chain that the payout
 * arrived at the locked rate.
 */
import { decodeFunctionData, type Address, type Hex } from "viem";
import { Api, ApiFailure, Pacer, sleep, type ErrorBody } from "./api.js";
import {
  ERC20_ABI,
  LOCK_MANAGER_ABI,
  SETTLEMENT_ABI,
  eventsIn,
  moved,
  type Chain,
  type Wallet,
} from "./chain.js";
import { amountsMatchRate, parseWad } from "./math.js";

export type Side = "sell_base" | "buy_base";

export interface Lock {
  id: string;
  status: string;
  side: Side;
  wallet: Address;
  receiver: Address;
  usdcNotional: string;
  deliverAmount: string;
  receiveAmount: string;
  rate: string;
  fee: string;
  partnerMarkup: string;
  deposit: string;
  maturity: string;
  openedAt: string | null;
  confirmedAt?: string | null;
  closedAt: string | null;
  chain: {
    chainId: number;
    lockId: string | null;
    createTx: string | null;
    closeTx: string | null;
  };
  transactions?: Array<{ to: Address; data: Hex; description: string }>;
  submitted?: string[];
}

export interface Quote {
  id: string;
  rate: string;
  deliverAmount: string;
  receiveAmount: string;
  fee: string;
  deposit: string;
  partnerMarkup: string;
}

/**
 * A KYB-approved customer of this organisation whose wallet is `wallet`: found, or made and
 * approved (the sandbox approves in about 5 seconds, then the keeper approves on LockManager).
 */
export async function ensureCustomer(api: Api, wallet: Address, name: string): Promise<string> {
  let after: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await api.must<{
      data: Array<{ id: string; wallets: string[]; kybStatus: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    }>("list customers", "GET", `/v1/customers?limit=100${after ? `&startingAfter=${after}` : ""}`);
    const mine = r.data.find(
      (c) =>
        c.kybStatus === "approved" &&
        c.wallets.some((w) => w.toLowerCase() === wallet.toLowerCase()),
    );
    if (mine) return mine.id;
    if (!r.hasMore || !r.nextCursor) break;
    after = r.nextCursor;
  }
  const c = await api.must<{ id: string }>("create customer", "POST", "/v1/customers", {
    name,
    country: "DE",
    wallets: [wallet],
  });
  await api.must("start KYB", "POST", `/v1/customers/${c.id}/kyb`, {
    company: name,
    country: "DE",
  });
  const end = Date.now() + 5 * 60_000;
  for (;;) {
    const got = await api.must<{ kybStatus: string }>(
      "get customer",
      "GET",
      `/v1/customers/${c.id}`,
    );
    if (got.kybStatus === "approved") return c.id;
    if (got.kybStatus === "rejected") throw new Error(`KYB was rejected for customer ${c.id}`);
    if (Date.now() > end) throw new Error(`KYB still ${got.kybStatus} after 5 minutes (${c.id})`);
    await sleep(3_000);
  }
}

export interface QuoteAsk {
  customerId: string;
  side: Side;
  usdcNotional: bigint;
  tenorSeconds?: number;
  receiver?: Address;
  wallet?: Address;
}

/** A quote, or the API's refusal (status and error body) as data. */
export async function quote(
  api: Api,
  pacer: Pacer | null,
  a: QuoteAsk,
): Promise<
  | { ok: true; quote: Quote; ms: number }
  | { ok: false; status: number; error: ErrorBody; ms: number }
> {
  await pacer?.wait();
  const r = await api.call<Quote & ErrorBody>("POST", "/v1/quotes", {
    pair: "USDC/EURC",
    side: a.side,
    usdcNotional: a.usdcNotional.toString(),
    tenorSeconds: a.tenorSeconds ?? 3600,
    customerId: a.customerId,
    ...(a.wallet ? { wallet: a.wallet } : {}),
    ...(a.receiver ? { receiver: a.receiver } : {}),
  });
  if (r.status === 201) return { ok: true, quote: r.body, ms: r.ms };
  return { ok: false, status: r.status, error: r.body, ms: r.ms };
}

const APPROVE = "0x095ea7b3";

export interface Locked {
  lock: Lock;
  createTx: Hex;
  /** Submit to receipt of the createLock transaction, ms. */
  receiptMs: number;
  /** Submit of createLock to the API reporting `active`, ms (null: not seen in time). */
  activeMs: number | null;
  /** The approve the API returned, skipped because the allowance already covered it. */
  skippedApprove: boolean;
}

/**
 * Accept a quote as an `unsigned` lock and send its transactions from the wallet. The API's
 * approve is skipped when the wallet's allowance already covers it (the metrics approve a large
 * allowance once), so each lock costs one transaction.
 */
export async function lockUnsigned(
  api: Api,
  chain: Chain,
  wallet: Wallet,
  quoteId: string,
  reference: string,
  o: { waitActive?: boolean } = {},
): Promise<Locked> {
  const l = await api.must<Lock>("create lock", "POST", "/v1/locks", {
    quoteId,
    execution: "unsigned",
    reference,
  });
  let createTx: Hex | null = null;
  let receiptMs = 0;
  let submittedAt = 0;
  let skippedApprove = false;
  for (const t of l.transactions ?? []) {
    if (t.data.startsWith(APPROVE)) {
      const { args } = decodeFunctionData({ abi: ERC20_ABI, data: t.data });
      const [spender, amount] = args as [Address, bigint];
      const have = await chain.client.readContract({
        address: t.to,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [wallet.address, spender],
      });
      if (have >= amount) {
        skippedApprove = true;
        continue;
      }
      await wallet.send(t.to, t.data);
      continue;
    }
    const sent = await wallet.send(t.to, t.data);
    createTx = sent.hash;
    receiptMs = sent.receiptMs;
    submittedAt = sent.submittedAt;
  }
  if (!createTx) throw new Error(`lock ${l.id}: the API returned no createLock transaction`);
  let activeMs: number | null = null;
  let lock = l;
  if (o.waitActive !== false) {
    lock = await waitForStatus(api, l.id, ["active"], 120_000, 500);
    activeMs = Date.now() - submittedAt;
  }
  return { lock, createTx, receiptMs, activeMs, skippedApprove };
}

/** Poll the lock until its status is one of `want` (and, for active, the chain id is known). */
export async function waitForStatus(
  api: Api,
  id: string,
  want: string[],
  timeoutMs: number,
  intervalMs = 2_000,
): Promise<Lock> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const l = await api.must<Lock>("get lock", "GET", `/v1/locks/${id}`);
    const ready = want.includes(l.status) && (l.status !== "active" || l.chain.lockId !== null);
    if (ready) return l;
    if (["settled", "cancelled", "defaulted", "expired"].includes(l.status)) {
      if (!want.includes(l.status))
        throw new Error(`lock ${id} ended ${l.status}, not ${want.join("/")}`);
    }
    if (Date.now() > end) {
      throw new Error(`lock ${id} still ${l.status} after ${Math.round(timeoutMs / 1000)} s`);
    }
    await sleep(intervalMs);
  }
}

/** Time travel (sandbox): to maturity, or past the default grace. Retries while indexing. */
export async function advance(api: Api, id: string, to: "maturity" | "grace_end") {
  for (let i = 0; ; i++) {
    const r = await api.call<Lock & { submitted: string[] }>(
      "POST",
      `/v1/sandbox/locks/${id}/advance`,
      { to },
    );
    if (r.status === 200) return r.body;
    if (r.status === 409 && i < 10 && /indexed/.test(JSON.stringify(r.body))) {
      await sleep(3_000);
      continue;
    }
    throw new ApiFailure(`advance ${id} to ${to}`, r);
  }
}

export interface PayoutCheck {
  ok: boolean;
  reasons: string[];
  deferred: boolean;
  paid: bigint;
}

/**
 * The chain's record of a settled lock: LockSettled for its id with the locked receive amount,
 * no PayoutOwed, exactly that amount of the receive token from Settlement to the receiver, the
 * deposit back to the customer, and amounts that match the locked rate.
 */
export async function checkSettled(chain: Chain, l: Lock): Promise<PayoutCheck> {
  const reasons: string[] = [];
  if (!l.chain.closeTx)
    return { ok: false, reasons: ["no close transaction"], deferred: false, paid: 0n };
  const receipt = await chain.client.getTransactionReceipt({ hash: l.chain.closeTx as Hex });
  const onchainId = BigInt(l.chain.lockId!);
  const settled = eventsIn(receipt, SETTLEMENT_ABI, chain.addr.settlement).filter(
    (e) => e.eventName === "LockSettled" && e.args.lockId === onchainId,
  );
  const owed = eventsIn(receipt, SETTLEMENT_ABI, chain.addr.settlement).some(
    (e) => e.eventName === "PayoutOwed" && e.args.lockId === onchainId,
  );
  const receiveToken = l.side === "sell_base" ? chain.addr.eurc : chain.addr.usdc;
  const deliverToken = l.side === "sell_base" ? chain.addr.usdc : chain.addr.eurc;
  const receive = BigInt(l.receiveAmount);
  const deliver = BigInt(l.deliverAmount);
  if (settled.length !== 1)
    reasons.push("no LockSettled event for the lock in its close transaction");
  else if (settled[0]!.args.receiveAmount !== receive) {
    reasons.push(`LockSettled paid ${settled[0]!.args.receiveAmount}, locked ${receive}`);
  }
  if (owed) reasons.push("payout deferred (PayoutOwed): Settlement's float was short");
  const paid = moved(receipt, receiveToken, chain.addr.settlement, l.receiver);
  if (!owed && paid !== receive) reasons.push(`receiver got ${paid}, locked ${receive}`);
  const delivered = moved(receipt, deliverToken, l.wallet, chain.addr.settlement);
  if (delivered !== deliver) reasons.push(`customer delivered ${delivered}, locked ${deliver}`);
  const depositBack = moved(receipt, chain.addr.usdc, chain.addr.escrow, l.wallet);
  if (depositBack !== BigInt(l.deposit)) {
    reasons.push(`deposit returned ${depositBack}, deposit ${l.deposit}`);
  }
  if (!amountsMatchRate(l.side, deliver, receive, parseWad(l.rate))) {
    reasons.push(`amounts ${deliver}/${receive} do not match the locked rate ${l.rate}`);
  }
  return { ok: reasons.length === 0, reasons, deferred: owed, paid };
}

/** LockManager's cancel event for the lock in a receipt. */
export function cancelledIn(
  chain: Chain,
  receipt: Parameters<typeof eventsIn>[0],
  onchainId: bigint,
) {
  return eventsIn(receipt, LOCK_MANAGER_ABI, chain.addr.lockManager).find(
    (e) => e.eventName === "LockCancelled" && e.args.lockId === onchainId,
  );
}

/** What Settlement can pay now in each token (held beyond what it owes). */
export async function floats(chain: Chain) {
  const read = (token: Address) =>
    chain.client.readContract({
      address: chain.addr.settlement,
      abi: SETTLEMENT_ABI,
      functionName: "floatAvailable",
      args: [token],
    });
  const [usdc, eurc] = await Promise.all([read(chain.addr.usdc), read(chain.addr.eurc)]);
  return { usdc, eurc };
}

/** The sandbox hedge read (another change adds GET /v1/sandbox/hedge); null when absent. */
export async function hedgeFor(
  api: Api,
  lockId: string,
): Promise<{ found: boolean; closed: boolean | null; raw: unknown } | null> {
  const r = await api.call<unknown>("GET", "/v1/sandbox/hedge");
  if (r.status === 404 || r.status === 405 || r.status >= 500) return null;
  if (r.status !== 200) return null;
  // Look for an entry about this lock anywhere in the answer, whatever its shape.
  const hits: Array<Record<string, unknown>> = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (Object.values(o).some((x) => x === lockId)) hits.push(o);
      Object.values(o).forEach(walk);
    }
  };
  walk(r.body);
  if (hits.length === 0) return { found: false, closed: null, raw: r.body };
  const closed = hits.some((h) => {
    const s = String(h.status ?? h.state ?? "").toLowerCase();
    return (
      ["closed", "flat", "unwound", "settled", "cancelled", "defaulted"].includes(s) ||
      h.open === false
    );
  });
  return { found: true, closed, raw: r.body };
}
