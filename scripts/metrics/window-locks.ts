/**
 * Owner metric "Flexible (window) locks": a customer uses the locked rate early in the window,
 * halfway through it and at expiry, and every part is correct (decision "Window locks
 * (2026-12-04)").
 *
 * Against a sandbox API (local or hosted) it sets up a customer whose checks pass, quotes and
 * creates a window lock (USDC/EURC, the window opening a day after the lock), then with sandbox
 * time travel:
 *   0. before the window: a drawdown is refused (409 WRONG_STATE);
 *   1. early (the window opens now): draws 25% of the USDC leg;
 *   2. mid-window (now halfway through it): draws 40% of it;
 *   3. expiry (maturity now): a drawdown is refused, and the remainder settles.
 * Each step is checked against the chain, not the API: the amounts follow from the locked rate
 * (WindowLockManager's rounding), the lock's remainder, deposit and reserve shrink by exactly
 * that, CollateralEscrow and CertaPool agree with it, the customer's wallet moves by exactly the
 * delivery, the payout and the deposit returned (and gas, from the receipts), and the receiver is
 * paid in full (not owed). At the end the parts add up to the lock's terms exactly, the lock is
 * settled, nothing is left in escrow or reserved, and the API shows both drawdowns, their
 * lock.drawdown events and the settled lock.
 *
 * It records one metric result, `window-locks`, like the other scripts of @certa/metrics
 * (run-all runs it as `window-locks`): FAIL lists every check that failed.
 *
 * Settings come from the environment only (never the command line, so a key stays out of the
 * shell history and the process list):
 *   CERTA_API_URL                the API (default the hosted sandbox; local: http://127.0.0.1:4300)
 *   CERTA_API_KEY                an sk_test_ key with the lock scope (unset: SKIP)
 *   WINDOW_PROOF_RPC_URL         the chain to check against (default CERTA_RPC_URL, else Arc
 *                                testnet's public RPC); read only, unless a wallet key is set
 *   WINDOW_PROOF_WALLET_KEY      optional: a funded wallet that signs its own transactions
 *                                (execution "unsigned"); without it, a WeaveOS-held sandbox wallet
 *                                (execution "managed") funded by the faucet
 *   WINDOW_PROOF_SIDE            sell_base (default: deliver USDC, receive EURC) or buy_base
 *   WINDOW_PROOF_NOTIONAL_MINOR  the USDC leg (default 3000000: 3 USDC)
 *   WINDOW_PROOF_TENOR_S         the lock's tenor (default 604800: a week)
 *   WINDOW_PROOF_DEPLOYMENTS     optional: the deployments JSON (WindowLockManager,
 *                                WindowSettlement, CollateralEscrow, CertaPool); default
 *                                contracts/deployments/31337-sandbox.json on the local chain,
 *                                else packages/config/src/deployments.json's "<chainId>-sandbox"
 *
 * Local stack: scripts/metrics/window-locks-local.sh. Hosted sandbox: set CERTA_API_KEY (and
 * WINDOW_PROOF_WALLET_KEY for your own wallet), then `pnpm --filter @certa/metrics window-locks`.
 * The hosted WindowSettlement needs a float of the receive token for the payouts to be paid,
 * not owed.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import * as viem from "viem";
import type { Address, Hex } from "viem";
import * as viemAccounts from "viem/accounts";
import { apiKey, apiUrl, runId } from "./lib/env.js";
import { REPO_ROOT, Recorder } from "./lib/report.js";
import { guard } from "./lib/run.js";

const env = process.env;
const API = apiUrl();
const RPC = env.WINDOW_PROOF_RPC_URL || env.CERTA_RPC_URL || "https://rpc.testnet.arc.io";
const WALLET_KEY = (env.WINDOW_PROOF_WALLET_KEY || undefined) as Hex | undefined;
const SIDE = (env.WINDOW_PROOF_SIDE || "sell_base") as "sell_base" | "buy_base";
const positive = (name: string, fallback: bigint) => {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^[1-9][0-9]*$/.test(raw)) throw new Error(`${name} must be a positive whole number`);
  return BigInt(raw);
};
const NOTIONAL = positive("WINDOW_PROOF_NOTIONAL_MINOR", 3_000_000n);
const TENOR = Number(positive("WINDOW_PROOF_TENOR_S", 604_800n));
const WAD = 10n ** 18n;
/** Arc's USDC is the gas token: 18 decimals natively, 6 through its ERC-20 interface. */
const NATIVE_PER_USDC_MINOR = 10n ** 12n;
const WINDOW_LOCK_ID_OFFSET = 1_000_000_000_000n;

if (SIDE !== "sell_base" && SIDE !== "buy_base") {
  throw new Error("WINDOW_PROOF_SIDE is sell_base or buy_base");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${msg}`);
const rec = new Recorder(
  "window-locks",
  "Flexible (window) locks",
  runId(),
  "a window lock drawn early, mid-window and at expiry: every part correct against the chain",
);
const failures = rec.failures;
let checks = 0;
function check(what: string, ok: boolean, detail = "") {
  checks++;
  if (ok) return;
  rec.fail(`${what}${detail ? `: ${detail}` : ""}`);
}
function same(what: string, got: bigint | string | number, want: bigint | string | number) {
  check(what, String(got) === String(want), `got ${got}, want ${want}`);
}

// ---------------------------------------------------------------- API

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${apiKey()}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(method === "POST" ? { "idempotency-key": `window-proof-${randomUUID()}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    // Rate limits are retried; a long wait (the faucet's once a day) is an answer.
    const wait = Number(res.headers.get("retry-after") ?? 2);
    if (res.status === 429 && attempt < 5 && wait <= 30) {
      await sleep(wait * 1000);
      continue;
    }
    if (!res.ok) {
      let code = "UNKNOWN";
      try {
        code = (JSON.parse(text) as { code?: string }).code ?? code;
      } catch {
        // Not JSON: keep UNKNOWN.
      }
      throw new ApiError(
        res.status,
        code,
        `${method} ${path}: ${res.status} ${text.slice(0, 300)}`,
      );
    }
    return (text ? JSON.parse(text) : null) as T;
  }
}

async function until<T>(what: string, fn: () => Promise<T | null>, ms: number): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== null) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(1500);
  }
}

interface Tx {
  chainId: number;
  to: Address;
  data: Hex;
  value: string;
}
interface Remaining {
  usdcNotional: string;
  deliverAmount: string;
  receiveAmount: string;
  deposit: string;
}
interface ApiLock {
  id: string;
  status: string;
  side: string;
  wallet: Address;
  receiver: Address;
  usdcNotional: string;
  deliverAmount: string;
  receiveAmount: string;
  deposit: string;
  rate: string;
  maturity: string;
  window: {
    windowStart: string;
    drawdowns: number;
    drawnUsdc: string;
    remaining: Remaining;
  } | null;
  chain: { lockId: string | null };
}
interface DrawdownResult {
  usdcAmount: string;
  deliverAmount: string;
  receiveAmount: string;
  depositReleased: string;
  remaining: Remaining;
  transactions: Tx[];
  submitted: Hex[];
}

// ---------------------------------------------------------------- chain

const LOCK = viem.parseAbi([
  "struct Lock { address customer; address receiver; bytes32 pairId; uint8 side; uint8 status; uint64 createdAt; uint64 maturity; address deliverToken; address receiveToken; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
  "struct Window { uint64 windowStart; uint32 drawdowns; uint256 usdcNotional; uint256 deliverAmount; uint256 receiveAmount; uint256 deposit; uint256 reserve; uint256 drawnUsdc; }",
  "function getLock(uint256 lockId) view returns (Lock)",
  "function getWindow(uint256 lockId) view returns (Window)",
  "function depositOf(uint256 lockId) view returns (uint256)",
  "function reserveOf(uint256 lockId) view returns (uint256)",
  "function balanceOf(address who) view returns (uint256)",
  "function floatAvailable(address token) view returns (uint256)",
  "function claimable(address token, address account) view returns (uint256)",
]);

const client = viem.createPublicClient({ transport: viem.http(RPC) });

interface Contracts {
  WindowLockManager: Address;
  WindowSettlement: Address;
  CollateralEscrow: Address;
  CertaPool: Address;
}

function contractsFor(chainId: number): Contracts {
  const file = env.WINDOW_PROOF_DEPLOYMENTS
    ? env.WINDOW_PROOF_DEPLOYMENTS
    : chainId === 31337
      ? `${REPO_ROOT}/contracts/deployments/31337-sandbox.json`
      : `${REPO_ROOT}/packages/config/src/deployments.json`;
  const json = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const c = (
    env.WINDOW_PROOF_DEPLOYMENTS || chainId === 31337 ? json : json[`${chainId}-sandbox`]
  ) as Partial<Contracts> | undefined;
  for (const k of ["WindowLockManager", "WindowSettlement", "CollateralEscrow", "CertaPool"]) {
    if (!c?.[k as keyof Contracts]) throw new Error(`No ${k} for chain ${chainId} in ${file}`);
  }
  return c as Contracts;
}

interface Snapshot {
  lock: {
    status: number;
    maturity: bigint;
    deliverToken: Address;
    receiveToken: Address;
    deliverAmount: bigint;
    receiveAmount: bigint;
    rate: bigint;
    usdcNotional: bigint;
    deposit: bigint;
    reserve: bigint;
    customer: Address;
    receiver: Address;
    side: number;
  };
  window: {
    windowStart: bigint;
    drawdowns: number;
    usdcNotional: bigint;
    deliverAmount: bigint;
    receiveAmount: bigint;
    deposit: bigint;
    reserve: bigint;
    drawnUsdc: bigint;
  };
  escrowDeposit: bigint;
  poolReserve: bigint;
  /** The customer's native balance (18 decimals; USDC is the gas token). */
  customerNative: bigint;
  /** The customer's and the receiver's EURC (6 decimals). */
  customerEurc: bigint;
  receiverEurc: bigint;
  receiverNative: bigint;
  owedToReceiver: bigint;
}

async function snapshot(c: Contracts, id: bigint, eurc: Address): Promise<Snapshot> {
  const read = <T>(address: Address, functionName: string, args: unknown[]) =>
    client.readContract({ address, abi: LOCK, functionName, args } as never) as Promise<T>;
  const lock = await read<Snapshot["lock"]>(c.WindowLockManager, "getLock", [id]);
  const window = await read<Snapshot["window"]>(c.WindowLockManager, "getWindow", [id]);
  const [escrowDeposit, poolReserve, customerNative, customerEurc, receiverEurc, receiverNative] =
    await Promise.all([
      read<bigint>(c.CollateralEscrow, "depositOf", [id]),
      read<bigint>(c.CertaPool, "reserveOf", [id]),
      client.getBalance({ address: lock.customer }),
      read<bigint>(eurc, "balanceOf", [lock.customer]),
      read<bigint>(eurc, "balanceOf", [lock.receiver]),
      client.getBalance({ address: lock.receiver }),
    ]);
  const owedToReceiver = await read<bigint>(c.WindowSettlement, "claimable", [
    lock.receiveToken,
    lock.receiver,
  ]);
  return {
    lock,
    window,
    escrowDeposit,
    poolReserve,
    customerNative,
    customerEurc,
    receiverEurc,
    receiverNative,
    owedToReceiver,
  };
}

/** What the customer paid in gas for these transactions (native units). */
async function gasPaid(hashes: Hex[], from: Address): Promise<bigint> {
  let total = 0n;
  for (const hash of hashes) {
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`Transaction ${hash} reverted`);
    if (r.from.toLowerCase() === from.toLowerCase()) total += r.gasUsed * r.effectiveGasPrice;
  }
  return total;
}

// ---------------------------------------------------------------- the wallet (unsigned)

const account = WALLET_KEY ? viemAccounts.privateKeyToAccount(WALLET_KEY) : undefined;

/** Sign and send what the API returned, in order; the hashes. */
async function sendAll(txs: Tx[], chainId: number): Promise<Hex[]> {
  if (!account) throw new Error("No wallet");
  const chain = viem.defineChain({
    id: chainId,
    name: `chain ${chainId}`,
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: [RPC] } },
  });
  const wallet = viem.createWalletClient({ account, chain, transport: viem.http(RPC) });
  const hashes: Hex[] = [];
  for (const t of txs) {
    const fees = await client.estimateFeesPerGas();
    const floor = 20n * 10n ** 9n; // Arc's minimum max fee per gas
    const maxFeePerGas = fees.maxFeePerGas > floor ? fees.maxFeePerGas : floor;
    const hash = await wallet.sendTransaction({
      to: t.to,
      data: t.data,
      value: BigInt(t.value),
      maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas ?? 10n ** 9n,
    });
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${hash} reverted`);
    hashes.push(hash);
  }
  return hashes;
}

// ---------------------------------------------------------------- the expected amounts

interface Part {
  usdcAmount: bigint;
  deliverAmount: bigint;
  receiveAmount: bigint;
  depositReleased: bigint;
}

/** WindowLockManager.recordDrawdown's amounts, computed here from the lock as the chain has it. */
function expectedPart(l: Snapshot["lock"], usdcAmount: bigint): Part {
  if (usdcAmount === l.usdcNotional) {
    return {
      usdcAmount,
      deliverAmount: l.deliverAmount,
      receiveAmount: l.receiveAmount,
      depositReleased: l.deposit,
    };
  }
  const min = (a: bigint, b: bigint) => (a < b ? a : b);
  const sell = l.side === 0;
  return {
    usdcAmount,
    deliverAmount: sell ? usdcAmount : min((usdcAmount * l.rate + WAD - 1n) / WAD, l.deliverAmount),
    receiveAmount: sell ? min((usdcAmount * l.rate) / WAD, l.receiveAmount) : usdcAmount,
    depositReleased: (l.deposit * usdcAmount) / l.usdcNotional,
  };
}

/**
 * Check one part (a drawdown, or the remainder settled at maturity) against the chain: before
 * and after, the API's figures, and the gas the customer paid.
 */
function checkPart(
  label: string,
  b: Snapshot,
  a: Snapshot,
  want: Part,
  got: Part | null,
  gas: bigint,
  final: boolean,
) {
  const sell = b.lock.side === 0;
  if (got) {
    same(`${label}: API usdcAmount`, got.usdcAmount, want.usdcAmount);
    same(`${label}: API deliverAmount`, got.deliverAmount, want.deliverAmount);
    same(`${label}: API receiveAmount`, got.receiveAmount, want.receiveAmount);
    same(`${label}: API depositReleased`, got.depositReleased, want.depositReleased);
  }
  // The locked rate: a part pays the rate on its USDC leg, rounded as the contract rounds.
  if (!final) {
    if (sell)
      same(
        `${label}: receive = usdc x rate`,
        want.receiveAmount,
        (want.usdcAmount * b.lock.rate) / WAD,
      );
    else
      same(
        `${label}: deliver = usdc x rate (rounded up)`,
        want.deliverAmount,
        (want.usdcAmount * b.lock.rate + WAD - 1n) / WAD,
      );
  }
  // The remainder.
  same(
    `${label}: remaining usdcNotional`,
    a.lock.usdcNotional,
    final ? b.lock.usdcNotional : b.lock.usdcNotional - want.usdcAmount,
  );
  if (!final) {
    same(
      `${label}: remaining deliverAmount`,
      a.lock.deliverAmount,
      b.lock.deliverAmount - want.deliverAmount,
    );
    same(
      `${label}: remaining receiveAmount`,
      a.lock.receiveAmount,
      b.lock.receiveAmount - want.receiveAmount,
    );
    same(`${label}: remaining deposit`, a.lock.deposit, b.lock.deposit - want.depositReleased);
    same(`${label}: drawnUsdc`, a.window.drawnUsdc, b.window.drawnUsdc + want.usdcAmount);
    same(`${label}: drawdowns`, a.window.drawdowns, b.window.drawdowns + 1);
    same(`${label}: status still active`, a.lock.status, 1);
    // The reserve shrinks pro rata to what is left (rounded up), unless the pool is
    // over-reserved, when the lock keeps its reserve (decision "Window locks").
    const target =
      (b.window.reserve * a.lock.usdcNotional + b.window.usdcNotional - 1n) / b.window.usdcNotional;
    check(
      `${label}: reserve shrinks to ${target}`,
      a.lock.reserve === target || a.lock.reserve === b.lock.reserve,
      `got ${a.lock.reserve} (was ${b.lock.reserve})`,
    );
    if (a.lock.reserve !== target) log(`  note: the pool is over-reserved; the reserve was kept`);
    same(`${label}: escrow holds the remaining deposit`, a.escrowDeposit, a.lock.deposit);
    same(`${label}: pool reserves the remaining reserve`, a.poolReserve, a.lock.reserve);
  } else {
    same(`${label}: status settled`, a.lock.status, 2);
    same(`${label}: escrow holds nothing`, a.escrowDeposit, 0n);
    same(`${label}: pool reserves nothing`, a.poolReserve, 0n);
  }
  // The wallets. The customer delivers and gets the deposit share back; the receiver is paid.
  same(`${label}: receiver not owed (paid from the float)`, a.owedToReceiver, b.owedToReceiver);
  const self = b.lock.customer.toLowerCase() === b.lock.receiver.toLowerCase();
  const eurcIn = sell ? want.receiveAmount : -want.deliverAmount;
  const usdcIn =
    (sell ? -want.deliverAmount : self ? want.receiveAmount : 0n) + want.depositReleased;
  same(
    `${label}: customer EURC moves by exactly ${eurcIn}`,
    a.customerEurc - b.customerEurc,
    sell && !self ? 0n : eurcIn,
  );
  same(
    `${label}: customer USDC moves by exactly ${usdcIn} (plus gas)`,
    a.customerNative - b.customerNative,
    usdcIn * NATIVE_PER_USDC_MINOR - gas,
  );
  if (!self) {
    if (sell)
      same(`${label}: receiver paid EURC`, a.receiverEurc - b.receiverEurc, want.receiveAmount);
    else
      same(
        `${label}: receiver paid USDC`,
        a.receiverNative - b.receiverNative,
        want.receiveAmount * NATIVE_PER_USDC_MINOR,
      );
  }
}

const asPart = (d: {
  usdcAmount: string;
  deliverAmount: string;
  receiveAmount: string;
  depositReleased: string;
}): Part => ({
  usdcAmount: BigInt(d.usdcAmount),
  deliverAmount: BigInt(d.deliverAmount),
  receiveAmount: BigInt(d.receiveAmount),
  depositReleased: BigInt(d.depositReleased),
});

// ---------------------------------------------------------------- the flow

const EURC: Address = "0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a";

async function customer(): Promise<{ id: string; wallet: Address }> {
  const name = "Window lock proof GmbH";
  const c = await api<{ id: string; managedWallet: Address | null }>("POST", "/v1/customers", {
    name,
    country: "DE",
    ...(account ? { wallets: [account.address] } : { wallets: [], managedWallet: true }),
  });
  await api("POST", `/v1/customers/${c.id}/kyb`, { company: name, country: "DE" });
  log(`customer ${c.id}: waiting for its checks`);
  await until(
    "KYB approval",
    async () => {
      const s = await api<{ kybStatus: string }>("GET", `/v1/customers/${c.id}`);
      if (s.kybStatus === "rejected") throw new Error("KYB rejected");
      return s.kybStatus === "approved" ? true : null;
    },
    180_000,
  );
  const wallet = account?.address ?? c.managedWallet;
  if (!wallet) throw new Error("The customer has no wallet");
  if (!account) {
    try {
      const g = await api<{ usdc: string; eurc: string; submitted: Hex[] }>(
        "POST",
        "/v1/sandbox/faucet",
        { customerId: c.id, ...(SIDE === "buy_base" ? { eurc: true } : {}) },
      );
      for (const hash of g.submitted) await client.waitForTransactionReceipt({ hash });
      log(`faucet: ${g.usdc} USDC and ${g.eurc} EURC minor units to ${wallet}`);
    } catch (e) {
      // Once a day per organisation: a new managed wallet then has nothing to lock with.
      throw new Error(
        `The faucet refused (${e instanceof Error ? e.message : String(e)}): use a new sandbox key, or a funded wallet in WINDOW_PROOF_WALLET_KEY`,
        { cause: e },
      );
    }
  }
  return { id: c.id, wallet };
}

/** Send a lock action (create, drawdown, settle) as the customer; the hashes the wallet sent. */
async function act<T extends { transactions: Tx[]; submitted: Hex[] }>(
  path: string,
  body: Record<string, unknown>,
  chainId: number,
): Promise<{ res: T; hashes: Hex[] }> {
  const res = await api<T>("POST", path, { ...body, execution: account ? "unsigned" : "managed" });
  const hashes = account ? await sendAll(res.transactions, chainId) : res.submitted;
  for (const hash of hashes) await client.waitForTransactionReceipt({ hash });
  return { res, hashes };
}

async function advance(lockId: string, to: string) {
  const r = await api<{ submitted: Hex[]; maturity: string }>(
    "POST",
    `/v1/sandbox/locks/${lockId}/advance`,
    { to },
  );
  for (const hash of r.submitted) await client.waitForTransactionReceipt({ hash });
  return r;
}

async function refused(what: string, fn: () => Promise<unknown>, status: number) {
  try {
    await fn();
    check(`${what} is refused`, false, "it was accepted");
  } catch (e) {
    check(
      `${what} is refused with ${status}`,
      e instanceof ApiError && e.status === status,
      e instanceof Error ? e.message : String(e),
    );
  }
}

async function main() {
  apiKey(); // Unset: SKIP, before anything is created.
  const chainId = await client.getChainId();
  const c = contractsFor(chainId);
  log(
    `chain ${chainId}: WindowLockManager ${c.WindowLockManager}, WindowSettlement ${c.WindowSettlement}`,
  );
  log(`mode: ${account ? `unsigned, wallet ${account.address}` : "managed sandbox wallet"}`);

  const cust = await customer();
  const block = await client.getBlock();
  const windowStart = new Date((Number(block.timestamp) + 86_400) * 1000).toISOString();
  const quote = await api<{
    id: string;
    windowStart: string | null;
    rate: string;
    receiveAmount: string;
    deliverAmount: string;
    deposit: string;
    fee: string;
  }>("POST", "/v1/quotes", {
    pair: "USDC/EURC",
    side: SIDE,
    usdcNotional: NOTIONAL.toString(),
    tenorSeconds: TENOR,
    customerId: cust.id,
    wallet: cust.wallet,
    windowStart,
  });
  same("quote carries the window", quote.windowStart ?? "none", windowStart);
  log(`quote ${quote.id}: rate ${quote.rate}, deposit ${quote.deposit}, fee ${quote.fee}`);

  // The payouts come from WindowSettlement's float: make sure it can pay them all.
  const payToken =
    SIDE === "sell_base" ? EURC : ("0x3600000000000000000000000000000000000000" as Address);
  const payTotal = BigInt(SIDE === "sell_base" ? quote.receiveAmount : NOTIONAL.toString());
  const float = (await client.readContract({
    address: c.WindowSettlement,
    abi: LOCK,
    functionName: "floatAvailable",
    args: [payToken],
  })) as bigint;
  if (float < payTotal) {
    throw new Error(
      `WindowSettlement's float holds ${float} of ${payToken}, under the ${payTotal} the lock pays out: the treasury tops it up with fundFloat`,
    );
  }

  const { res: created } = await act<ApiLock & { transactions: Tx[]; submitted: Hex[] }>(
    "/v1/locks",
    { quoteId: quote.id },
    chainId,
  );
  const lockId = created.id;
  const lock = await until(
    "the lock to be active",
    async () => {
      const l = await api<ApiLock>("GET", `/v1/locks/${lockId}`);
      return l.status === "active" && l.chain.lockId ? l : null;
    },
    120_000,
  );
  const id = BigInt(lock.chain.lockId!);
  check("a window lock id (above the offset)", id > WINDOW_LOCK_ID_OFFSET, String(id));
  let s = await snapshot(c, id, EURC);
  log(`lock ${lockId} (on-chain ${id}): ${s.lock.usdcNotional} USDC minor, rate ${s.lock.rate}`);

  // The terms on the chain are the quote's.
  same("on-chain usdcNotional", s.lock.usdcNotional, NOTIONAL);
  same("on-chain deliverAmount", s.lock.deliverAmount, quote.deliverAmount);
  same("on-chain receiveAmount", s.lock.receiveAmount, quote.receiveAmount);
  same("on-chain deposit", s.lock.deposit, quote.deposit);
  same(
    "on-chain rate",
    viem.formatUnits(s.lock.rate, 18).replace(/\.?0+$/, ""),
    quote.rate.replace(/\.?0+$/, ""),
  );
  same("on-chain windowStart", s.window.windowStart, BigInt(Date.parse(windowStart) / 1000));
  same("escrow holds the deposit", s.escrowDeposit, s.lock.deposit);
  same("pool reserves the lock's reserve", s.poolReserve, s.lock.reserve);
  const terms = { ...s.window };
  const L = s.lock.maturity - s.window.windowStart;

  // 0. Before the window opens.
  await refused(
    "a drawdown before the window",
    () =>
      api("POST", `/v1/locks/${lockId}/drawdowns`, {
        usdcAmount: "1000",
        execution: account ? "unsigned" : "managed",
      }),
    409,
  );

  const parts: Part[] = [];
  const draw = async (label: string, usdcAmount: bigint) => {
    const before = await snapshot(c, id, EURC);
    const want = expectedPart(before.lock, usdcAmount);
    const { res, hashes } = await act<DrawdownResult>(
      `/v1/locks/${lockId}/drawdowns`,
      { usdcAmount: usdcAmount.toString() },
      chainId,
    );
    const gas = await gasPaid(hashes, before.lock.customer);
    const after = await snapshot(c, id, EURC);
    checkPart(label, before, after, want, asPart(res), gas, false);
    same(`${label}: API remaining`, res.remaining.usdcNotional, after.lock.usdcNotional);
    parts.push(want);
    log(
      `${label}: drew ${want.usdcAmount} USDC: delivered ${want.deliverAmount}, received ${want.receiveAmount}, deposit back ${want.depositReleased}; left ${after.lock.usdcNotional}, reserve ${after.lock.reserve}`,
    );
    return after;
  };

  // 1. Early: the window opens now.
  await advance(lockId, "window_start");
  s = await snapshot(c, id, EURC);
  same("early: the window keeps its length", s.lock.maturity - s.window.windowStart, L);
  await draw("early", (NOTIONAL * 25n) / 100n);

  // 2. Mid-window: now halfway through it.
  await advance(lockId, "mid_window");
  s = await snapshot(c, id, EURC);
  same("mid: the window keeps its length", s.lock.maturity - s.window.windowStart, L);
  const now = (await client.getBlock()).timestamp;
  check("mid: now is inside the window", s.window.windowStart <= now && now < s.lock.maturity);
  await draw("mid", (NOTIONAL * 40n) / 100n);

  // 3. Expiry: maturity now. No more drawdowns; the remainder settles at the locked rate.
  await advance(lockId, "maturity");
  await refused(
    "a drawdown at maturity",
    () =>
      api("POST", `/v1/locks/${lockId}/drawdowns`, {
        usdcAmount: "1000",
        execution: account ? "unsigned" : "managed",
      }),
    409,
  );
  const before = await snapshot(c, id, EURC);
  const rest = expectedPart(before.lock, before.lock.usdcNotional);
  const { hashes } = await act<{ transactions: Tx[]; submitted: Hex[] }>(
    `/v1/locks/${lockId}/settle`,
    {},
    chainId,
  );
  const after = await snapshot(c, id, EURC);
  checkPart("expiry", before, after, rest, null, await gasPaid(hashes, before.lock.customer), true);
  parts.push(rest);
  log(
    `expiry: settled ${rest.usdcAmount} USDC: delivered ${rest.deliverAmount}, received ${rest.receiveAmount}, deposit back ${rest.depositReleased}`,
  );

  // The parts add up to the lock's terms exactly; the last carries the rounding.
  const sum = (k: keyof Part) => parts.reduce((t, p) => t + p[k], 0n);
  same("total USDC leg", sum("usdcAmount"), terms.usdcNotional);
  same("total delivered", sum("deliverAmount"), terms.deliverAmount);
  same("total received", sum("receiveAmount"), terms.receiveAmount);
  same("total deposit back", sum("depositReleased"), terms.deposit);
  const sell = SIDE === "sell_base";
  const atRate = sell
    ? (rest.usdcAmount * before.lock.rate) / WAD
    : (rest.usdcAmount * before.lock.rate + WAD - 1n) / WAD;
  const dust = sell ? rest.receiveAmount - atRate : atRate - rest.deliverAmount;
  check(
    "the remainder at the locked rate, give or take a unit per earlier part",
    dust >= 0n && dust <= 2n,
    `dust ${dust}`,
  );
  log(`rounding: the remainder carries ${dust} minor unit(s) the earlier drawdowns' rounding left`);

  // The API's side: the mirror, the drawdowns and their events (once the indexer has them).
  const final = await until(
    "the API to show the lock settled",
    async () => {
      const l = await api<ApiLock>("GET", `/v1/locks/${lockId}`);
      return l.status === "settled" ? l : null;
    },
    90_000,
  );
  same("API window drawdowns", final.window?.drawdowns ?? -1, 2);
  same(
    "API window drawnUsdc",
    final.window?.drawnUsdc ?? "",
    parts[0]!.usdcAmount + parts[1]!.usdcAmount,
  );
  const rows = await api<{
    data: Array<{
      seq: number;
      usdcAmount: string;
      receiveAmount: string;
      depositReleased: string;
    }>;
  }>("GET", `/v1/locks/${lockId}/drawdowns`);
  same("API drawdown rows", rows.data.length, 2);
  for (const [i, r] of [...rows.data].sort((x, y) => x.seq - y.seq).entries()) {
    same(`API drawdown ${i + 1} usdcAmount`, r.usdcAmount, parts[i]!.usdcAmount);
    same(`API drawdown ${i + 1} receiveAmount`, r.receiveAmount, parts[i]!.receiveAmount);
    same(`API drawdown ${i + 1} depositReleased`, r.depositReleased, parts[i]!.depositReleased);
  }
  const events = await until(
    "lock.drawdown events",
    async () => {
      const page = await api<{ data: Array<{ type: string; data: { id?: string } }> }>(
        "GET",
        "/v1/events?type=lock.drawdown&limit=100",
      );
      const mine = page.data.filter((e) => e.data.id === lockId);
      return mine.length >= 2 ? mine : null;
    },
    60_000,
  ).catch(() => []);
  same("lock.drawdown events", events.length, 2);

  console.log("");
  console.log(`Window lock ${lockId} (${SIDE}, ${NOTIONAL} USDC minor, rate ${quote.rate})`);
  console.log("  part     usdc       deliver    receive    deposit back");
  for (const [i, p] of parts.entries()) {
    const name = ["early", "mid", "expiry"][i]!;
    console.log(
      `  ${name.padEnd(8)} ${String(p.usdcAmount).padEnd(10)} ${String(p.deliverAmount).padEnd(10)} ${String(p.receiveAmount).padEnd(10)} ${p.depositReleased}`,
    );
  }
  console.log(`  checks: ${checks - failures.length}/${checks} passed`);
  Object.assign(rec.figures, {
    lock: lockId,
    "on-chain lock id": String(id),
    side: SIDE,
    "USDC leg (minor)": NOTIONAL.toString(),
    rate: quote.rate,
    execution: account ? "unsigned" : "managed",
    checks,
    "checks passed": checks - failures.length,
    ...Object.fromEntries(
      parts.map((p, i) => [
        `${["early", "mid", "expiry"][i]!}: usdc / deliver / receive / deposit back`,
        `${p.usdcAmount} / ${p.deliverAmount} / ${p.receiveAmount} / ${p.depositReleased}`,
      ]),
    ),
  });
  rec.save(
    `window lock ${lockId}: early, mid-window and expiry parts, ${checks - failures.length}/${checks} checks passed`,
  );
}

await guard([rec], main);
