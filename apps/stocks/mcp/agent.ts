/**
 * What the Stock Locks MCP server does, apart from MCP itself: read its settings, ask the
 * demo for a signed quote (paid per call with x402), and send the agent's own transactions.
 *
 * Settings come from the environment, or from apps/stocks/.env.agent (git-ignored) if it
 * exists (or the file AGENT_ENV_FILE names), so the agent key is never typed on a command line:
 *
 *   AGENT_PRIVATE_KEY   A Base Sepolia test key. It pays for quotes (Circle test USDC) and
 *                       sends createLock and settle (test ETH for gas). Optional: without it
 *                       the server only reads positions.
 *   CERTA_STOCKS_URL    The demo site (default https://certa-stocks.vercel.app).
 *   CERTA_X402          "off" to ask the page's free /api/quote instead of the x402-paid
 *                       /api/agent/quote: for a local anvil chain, where x402 cannot settle.
 *   STOCKS_CHAIN        "base-sepolia" (default) or "local" (anvil, port 8546).
 *   STOCKS_RPC_URL      RPC for that chain.
 *   NEXT_PUBLIC_BUILDER_CODE  The Base Builder Code, appended to every transaction (ERC-8021).
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deploymentAddresses } from "@certa/config";
import {
  deploymentFrom,
  erc20Abi,
  faucetCall,
  findSettlementRound,
  formatUnits,
  lockCalls,
  navFeedAbi,
  payoff,
  perShare,
  positions,
  quoteFromJson,
  settleCalls,
  stockById,
  stockLockManagerAbi,
  type Call,
  type Deployment,
  type Position,
  type StockQuoteJson,
} from "@certa/stock-locks";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { Attribution } from "ox/erc8021";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  http,
  isAddress,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { baseSepolia, foundry } from "viem/chains";

export interface AgentConfig {
  siteUrl: string;
  paidQuotes: boolean;
  chain: Chain;
  rpcUrl: string;
  deployment: Deployment | null;
  deploymentError?: string;
  account: PrivateKeyAccount | null;
  builderSuffix: Hex | undefined;
}

const LOCAL_DEPLOYMENT = fileURLToPath(
  new URL("../../../contracts/deployments/31337-sandbox.json", import.meta.url),
);
const ENV_FILE = fileURLToPath(new URL("../.env.agent", import.meta.url));

/** Load apps/stocks/.env.agent into process.env, without overriding what is already set. */
export function loadEnvFile(file: string = ENV_FILE): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    const value = m[2]!.replace(/^(['"])(.*)\1$/, "$2");
    process.env[m[1]!] ??= value;
  }
}

export function readConfig(env: Readonly<Record<string, string | undefined>>): AgentConfig {
  const local = env.STOCKS_CHAIN === "local";
  // The demo's local deploy puts Multicall3 at its canonical address (anvil_setCode).
  const chain: Chain = local
    ? {
        ...foundry,
        contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
      }
    : baseSepolia;
  const rpcUrl =
    env.STOCKS_RPC_URL?.trim() || (local ? "http://127.0.0.1:8546" : "https://sepolia.base.org");

  let deployment: Deployment | null = null;
  let deploymentError: string | undefined;
  const addresses = local
    ? existsSync(LOCAL_DEPLOYMENT)
      ? (JSON.parse(readFileSync(LOCAL_DEPLOYMENT, "utf8")) as Record<string, string>)
      : undefined
    : deploymentAddresses("84532-sandbox");
  if (addresses?.StockLockManager) {
    deployment = deploymentFrom(chain.id, addresses, true);
  } else {
    deploymentError = local
      ? "No local deployment: run pnpm --filter @certa/contracts deploy:stocks:local."
      : "The Stock Locks contracts are not deployed on Base Sepolia yet.";
  }

  const key = env.AGENT_PRIVATE_KEY?.trim();
  if (key && !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error("AGENT_PRIVATE_KEY must be a 0x-prefixed 32-byte hex key.");
  }
  const code = env.NEXT_PUBLIC_BUILDER_CODE?.trim();
  return {
    siteUrl: (env.CERTA_STOCKS_URL?.trim() || "https://certa-stocks.vercel.app").replace(/\/$/, ""),
    paidQuotes: env.CERTA_X402 !== "off",
    chain,
    rpcUrl,
    deployment,
    deploymentError,
    account: key ? privateKeyToAccount(key as Hex) : null,
    builderSuffix:
      code && /^[A-Za-z0-9_-]{1,64}$/.test(code)
        ? Attribution.toDataSuffix({ codes: [code] })
        : undefined,
  };
}

export class AgentError extends Error {
  override name = "AgentError";
}

export function need<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new AgentError(message);
  return value;
}

/** Plain words for an x402 facilitator refusal. */
export function explainPaymentFailure(reason: string | undefined): string {
  if (reason?.includes("insufficient_balance")) {
    return "The agent has no Base Sepolia USDC for the x402 quote fee. Fund its address with Circle test USDC.";
  }
  if (reason?.includes("signature")) {
    return (
      "The facilitator rejected the agent's payment signature. If the key is a well-known " +
      "development key, its address may carry someone's EIP-7702 delegation on Base Sepolia: " +
      "use a fresh key."
    );
  }
  return `The x402 payment for the quote failed${reason ? ` (${reason})` : ""}.`;
}

export interface QuoteInput {
  symbol: string;
  product: "forward" | "earnings" | "collar";
  direction: "long" | "short";
  shares: string;
  date: string;
  timing?: "before-open" | "after-close";
  protection?: number;
}

export interface SignedQuoteJson {
  quote: StockQuoteJson;
  signature: Hex;
  terms: Record<string, unknown>;
}

export class Agent {
  readonly reader: PublicClient;
  private readonly paidFetch: typeof fetch | null;
  /** Quotes this session was given, by nonce, so `lock` takes an id rather than the JSON. */
  private readonly quotes = new Map<string, SignedQuoteJson>();

  constructor(readonly config: AgentConfig) {
    this.reader = createPublicClient({ chain: config.chain, transport: http(config.rpcUrl) });
    if (config.account && config.paidQuotes) {
      const client = new x402Client();
      registerExactEvmScheme(client, { signer: config.account, networks: ["eip155:84532"] });
      this.paidFetch = wrapFetchWithPayment(fetch, client);
    } else {
      this.paidFetch = null;
    }
  }

  get address(): Address | null {
    return this.config.account?.address ?? null;
  }

  private deployment(): Deployment {
    return need(this.config.deployment, this.config.deploymentError ?? "No deployment.");
  }

  /** A signed quote for the agent's own address. Paid with x402 unless CERTA_X402=off. */
  async quote(input: QuoteInput): Promise<{ quoteId: string } & SignedQuoteJson> {
    const account = need(this.address, "Set AGENT_PRIVATE_KEY to get quotes and lock.");
    const paid = this.config.paidQuotes;
    const doFetch = paid ? need(this.paidFetch, "x402 is not set up.") : fetch;
    const url = `${this.config.siteUrl}${paid ? "/api/agent/quote" : "/api/quote"}`;
    const res = await doFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...input, account, notUsPerson: true }),
    });
    const body = (await res.json().catch(() => null)) as
      (SignedQuoteJson & { error?: string }) | null;
    if (!res.ok || !body?.quote) {
      if (res.status === 402) throw new AgentError(explainPaymentFailure(body?.error));
      throw new AgentError(body?.error ?? `The quote request failed (HTTP ${res.status}).`);
    }
    const quoteId = body.quote.nonce;
    this.quotes.set(quoteId, body);
    return { quoteId, ...body };
  }

  /** Approve and createLock for a quote from `quote`. Returns the new lock's id. */
  async lock(quoteId: string): Promise<{ lockId: string; hashes: Hex[] }> {
    const d = this.deployment();
    const signed = need(this.quotes.get(quoteId), "Unknown quoteId: get a quote first.");
    const quote = quoteFromJson(signed.quote);
    if (Number(quote.expiry) <= Math.floor(Date.now() / 1000)) {
      this.quotes.delete(quoteId);
      throw new AgentError("That quote has expired: quotes last two minutes. Ask again.");
    }
    const hashes = await this.send(lockCalls(d, quote, signed.signature));
    this.quotes.delete(quoteId);
    const receipt = await this.reader.getTransactionReceipt({ hash: hashes[hashes.length - 1]! });
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== d.stockLockManager.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: stockLockManagerAbi, ...log });
        if (ev.eventName === "LockCreated") return { lockId: ev.args.lockId.toString(), hashes };
      } catch {
        // not one of ours
      }
    }
    throw new AgentError("The lock transaction did not emit LockCreated.");
  }

  /**
   * Settle a matured lock the agent holds, at the first NAV published at or after maturity.
   * If the loss could exceed the deposit, the shortfall is approved first.
   */
  async settle(lockId: bigint): Promise<{ hashes: Hex[]; position: Position | undefined }> {
    const d = this.deployment();
    const lock = await this.reader.readContract({
      address: d.stockLockManager,
      abi: stockLockManagerAbi,
      functionName: "getLock",
      args: [lockId],
    });
    if (lock.status !== 1) throw new AgentError(`Lock #${lockId} is not active.`);
    const stock = need(stockById(lock.stockId), "Unknown stock on this lock.");
    const feed = need(d.feeds[stock.symbol], `${stock.symbol} has no feed.`);
    if (Number(lock.maturity) > Math.floor(Date.now() / 1000)) {
      throw new AgentError(
        `Lock #${lockId} matures at ${new Date(Number(lock.maturity) * 1000).toISOString()}.` +
          (d.sandbox ? " On the demo, time_travel brings it forward." : ""),
      );
    }
    const round = await findSettlementRound(this.reader, feed, lock.maturity);
    if (round === null) {
      throw new AgentError("No price has been published since maturity yet. Try again soon.");
    }
    const r = await this.reader.readContract({
      address: feed,
      abi: navFeedAbi,
      functionName: "getRoundData",
      args: [round],
    });
    const pnl = payoff(
      lock.direction === 0 ? "long" : "short",
      lock.quantity,
      lock.lowerStrike,
      lock.upperStrike,
      r[1] * 10n ** 10n,
    );
    const shortfall = pnl < 0n && -pnl > lock.deposit ? -pnl - lock.deposit : 0n;
    const hashes = await this.send(settleCalls(d, lockId, round, shortfall));
    const mine = await positions(this.reader, d, this.address ?? undefined);
    return { hashes, position: mine.find((p) => p.lockId === lockId) };
  }

  async positions(owner?: string): Promise<Position[]> {
    const who = owner ?? this.address;
    if (who !== null && who !== undefined && !isAddress(who)) {
      throw new AgentError("owner is not an address.");
    }
    return positions(this.reader, this.deployment(), (who as Address | null) ?? undefined);
  }

  /** Test USDC from the demo token's faucet, and the agent's balance after. */
  async faucet(): Promise<{ hash: Hex; balanceUsdc: string }> {
    const d = this.deployment();
    const [hash] = await this.send([faucetCall(d)]);
    const balance = await this.reader.readContract({
      address: d.usdc,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [need(this.address, "No agent key.")],
    });
    return { hash: hash!, balanceUsdc: formatUnits(balance, 6, 2) };
  }

  /** Demo only: ask the site to move an active lock's maturity to now (sandbox time travel). */
  async timeTravel(lockId: bigint): Promise<unknown> {
    const res = await fetch(`${this.config.siteUrl}/api/time-travel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lockId: lockId.toString() }),
    });
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) throw new AgentError(body?.error ?? `Time travel failed (HTTP ${res.status}).`);
    return body;
  }

  /** Send calls one by one from the agent key, waiting for each, with the Builder Code. */
  private async send(calls: Call[]): Promise<Hex[]> {
    const account = need(this.config.account, "Set AGENT_PRIVATE_KEY to send transactions.");
    const wallet = createWalletClient({
      account,
      chain: this.config.chain,
      transport: http(this.config.rpcUrl),
      dataSuffix: this.config.builderSuffix,
    });
    const hashes: Hex[] = [];
    for (const call of calls) {
      await this.reader.call({ account: account.address, to: call.to, data: call.data });
      const hash = await wallet.sendTransaction({ to: call.to, data: call.data });
      const receipt = await this.reader.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new AgentError(`Transaction ${hash} reverted.`);
      hashes.push(hash);
    }
    return hashes;
  }
}

/** A position as plain JSON for an agent: amounts in USDC and per-share dollars. */
export function describePosition(p: Position) {
  const m = p.multiplierAtLock;
  const usd = (wad: bigint) => formatUnits(perShare(wad, m), 18, 2);
  return {
    lockId: p.lockId.toString(),
    owner: p.owner,
    symbol: p.symbol,
    product: p.product,
    direction: p.direction,
    status: p.status,
    maturity: new Date(p.maturity * 1000).toISOString(),
    eventTime: p.eventTime ? new Date(p.eventTime * 1000).toISOString() : null,
    shares: formatUnits((p.quantity * m) / 10n ** 18n, 8, 4),
    lowerPerShare: usd(p.lowerStrike),
    upperPerShare: usd(p.upperStrike),
    notionalUsdc: formatUnits(p.usdcNotional, 6, 2),
    depositUsdc: formatUnits(p.deposit, 6, 2),
    settlement: p.settlement
      ? {
          navPerShare: formatUnits(perShare(p.settlement.nav, p.settlement.multiplier), 18, 2),
          pnlUsdc: formatUnits(p.settlement.pnl, 6, 2),
          navUpdatedAt: new Date(p.settlement.navUpdatedAt * 1000).toISOString(),
        }
      : null,
  };
}
