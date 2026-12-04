/**
 * On-chain reads and call builders for Stock Locks. Calls are returned as `{ to, data }`
 * so any wallet can send them: one by one (an injected wallet, an agent key) or batched
 * in one `wallet_sendCalls` (Base Account, with sponsored gas).
 */
import { encodeFunctionData, getAddress, type Address, type Hex, type PublicClient } from "viem";
import {
  b20RegistryAbi,
  directionOf,
  erc20Abi,
  navFeedAbi,
  productOf,
  stockLockManagerAbi,
  type Direction,
  type Product,
} from "./abi.js";
import type { StockQuote } from "./quote.js";
import { STOCKS, stockById, type Symbol } from "./stocks.js";

export interface Deployment {
  chainId: number;
  stockLockManager: Address;
  oracle: Address;
  registry: Address;
  usdc: Address;
  feeds: Partial<Record<Symbol, Address>>;
  tokens: Partial<Record<Symbol, Address>>;
  /** True for the Base Sepolia demo (SandboxStockLockManager, with time travel). */
  sandbox: boolean;
}

/** Build a Deployment from contracts/deployments/<chainId>[-sandbox].json. */
export function deploymentFrom(
  chainId: number,
  addresses: Readonly<Record<string, string>>,
  sandbox: boolean,
): Deployment {
  const at = (k: string) => {
    const a = addresses[k];
    if (!a) throw new Error(`Deployment is missing ${k}`);
    return getAddress(a);
  };
  const feeds: Partial<Record<Symbol, Address>> = {};
  const tokens: Partial<Record<Symbol, Address>> = {};
  for (const s of STOCKS) {
    if (addresses[`NavFeed_${s.symbol}`]) feeds[s.symbol] = at(`NavFeed_${s.symbol}`);
    if (addresses[`B20_${s.symbol}`]) tokens[s.symbol] = at(`B20_${s.symbol}`);
  }
  return {
    chainId,
    stockLockManager: at("StockLockManager"),
    oracle: at("B20NavOracle"),
    registry: at("B20Registry"),
    usdc: at("TestUSDC"),
    feeds,
    tokens,
    sandbox,
  };
}

export interface Call {
  to: Address;
  data: Hex;
}

export interface MarketRead {
  nav: bigint;
  navUpdatedAt: number;
  roundId: bigint;
  multiplier: bigint;
  oraclePaused: boolean;
}

/** The feed's latest NAV and the registry's multiplier and pause flag (never reverts on stale). */
export async function readMarket(
  client: PublicClient,
  d: Deployment,
  symbol: Symbol,
): Promise<MarketRead> {
  const feed = d.feeds[symbol];
  const token = d.tokens[symbol];
  if (!feed || !token) throw new Error(`${symbol} is not deployed`);
  const [round, params] = await Promise.all([
    client
      .readContract({ address: feed, abi: navFeedAbi, functionName: "latestRoundData" })
      .catch(() => null),
    client.readContract({
      address: d.registry,
      abi: b20RegistryAbi,
      functionName: "getOracleParams",
      args: [token],
    }),
  ]);
  return {
    nav: round ? round[1] * 10n ** 10n : 0n,
    navUpdatedAt: round ? Number(round[3]) : 0,
    roundId: round ? round[0] : 0n,
    multiplier: params[0],
    oraclePaused: params[1],
  };
}

/**
 * The round a matured lock settles at: the first one published at or after maturity. Walks
 * back from the latest round. Returns null if no round has been published since maturity.
 */
export async function findSettlementRound(
  client: PublicClient,
  feed: Address,
  maturity: bigint,
  maxSteps = 500,
): Promise<bigint | null> {
  const latest = await client.readContract({
    address: feed,
    abi: navFeedAbi,
    functionName: "latestRoundData",
  });
  if (latest[3] < maturity) return null;
  let found = latest[0];
  for (let id = latest[0] - 1n, i = 0; id >= 1n && i < maxSteps; id--, i++) {
    const r = await client
      .readContract({ address: feed, abi: navFeedAbi, functionName: "getRoundData", args: [id] })
      .catch(() => null);
    if (!r || r[3] < maturity) break;
    found = id;
  }
  return found;
}

export interface Position {
  lockId: bigint;
  owner: Address;
  creator: Address;
  symbol: Symbol | "?";
  product: Product;
  direction: Direction;
  status: "Active" | "Settled" | "Defaulted" | "None";
  createdAt: number;
  eventTime: number;
  maturity: number;
  quantity: bigint;
  lowerStrike: bigint;
  upperStrike: bigint;
  multiplierAtLock: bigint;
  usdcNotional: bigint;
  deposit: bigint;
  settlement?: { nav: bigint; multiplier: bigint; pnl: bigint; navUpdatedAt: number };
}

const STATUS = ["None", "Active", "Settled", "Defaulted"] as const;

/** Locks held by `owner` (or all, if omitted), newest first, scanning the last `window` ids. */
export async function positions(
  client: PublicClient,
  d: Deployment,
  owner?: Address,
  window = 400,
): Promise<Position[]> {
  const next = await client.readContract({
    address: d.stockLockManager,
    abi: stockLockManagerAbi,
    functionName: "nextLockId",
  });
  const ids: bigint[] = [];
  for (let id = next - 1n; id >= 1n && ids.length < window; id--) ids.push(id);
  if (ids.length === 0) return [];
  const slm = { address: d.stockLockManager, abi: stockLockManagerAbi } as const;
  const owners = await client.multicall({
    contracts: ids.map((id) => ({ ...slm, functionName: "ownerOf", args: [id] }) as const),
  });
  const mine = ids.filter((_, i) => {
    const o = owners[i];
    return o?.status === "success" && (!owner || o.result.toLowerCase() === owner.toLowerCase());
  });
  if (mine.length === 0) return [];
  const [locks, settlements] = await Promise.all([
    client.multicall({
      contracts: mine.map((id) => ({ ...slm, functionName: "getLock", args: [id] }) as const),
      allowFailure: false,
    }),
    client.multicall({
      contracts: mine.map((id) => ({ ...slm, functionName: "getSettlement", args: [id] }) as const),
      allowFailure: false,
    }),
  ]);
  return mine.map((lockId, i) => {
    const l = locks[i]!;
    const s = settlements[i]!;
    const ownerIdx = ids.indexOf(lockId);
    const o = owners[ownerIdx];
    const status = STATUS[l.status] ?? "None";
    return {
      lockId,
      owner: o?.status === "success" ? o.result : l.creator,
      creator: l.creator,
      symbol: stockById(l.stockId)?.symbol ?? "?",
      product: productOf(l.product),
      direction: directionOf(l.direction),
      status,
      createdAt: Number(l.createdAt),
      eventTime: Number(l.eventTime),
      maturity: Number(l.maturity),
      quantity: l.quantity,
      lowerStrike: l.lowerStrike,
      upperStrike: l.upperStrike,
      multiplierAtLock: l.multiplierAtLock,
      usdcNotional: l.usdcNotional,
      deposit: l.deposit,
      settlement:
        status === "Settled" || status === "Defaulted"
          ? {
              nav: s.nav,
              multiplier: s.multiplier,
              pnl: s.pnl,
              navUpdatedAt: Number(s.navUpdatedAt),
            }
          : undefined,
    };
  });
}

function approve(token: Address, spender: Address, amount: bigint): Call {
  return {
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
  };
}

/** Approve the deposit, fee and markup, then create the lock. */
export function lockCalls(d: Deployment, quote: StockQuote, signature: Hex): Call[] {
  const upfront = quote.deposit + quote.fee + quote.partnerMarkup;
  return [
    approve(d.usdc, d.stockLockManager, upfront),
    {
      to: d.stockLockManager,
      data: encodeFunctionData({
        abi: stockLockManagerAbi,
        functionName: "createLock",
        args: [quote, signature],
      }),
    },
  ];
}

/**
 * Settle at `roundId`. If the holder may owe more than the deposit, `maxShortfall` USDC is
 * approved first so the contract can pull it.
 */
export function settleCalls(
  d: Deployment,
  lockId: bigint,
  roundId: bigint,
  maxShortfall = 0n,
): Call[] {
  const calls: Call[] = [];
  if (maxShortfall > 0n) calls.push(approve(d.usdc, d.stockLockManager, maxShortfall));
  calls.push({
    to: d.stockLockManager,
    data: encodeFunctionData({
      abi: stockLockManagerAbi,
      functionName: "settle",
      args: [lockId, roundId],
    }),
  });
  return calls;
}

export function faucetCall(d: Deployment): Call {
  return { to: d.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "faucet" }) };
}

export function transferCall(d: Deployment, from: Address, to: Address, lockId: bigint): Call {
  return {
    to: d.stockLockManager,
    data: encodeFunctionData({
      abi: stockLockManagerAbi,
      functionName: "transferFrom",
      args: [from, to, lockId],
    }),
  };
}
