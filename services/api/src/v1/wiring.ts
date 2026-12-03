/**
 * Builds the /v1 quote engine (as the pricing service does, P1) and the lock contracts from
 * the environment.
 */
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { publicClient, type TxSigner } from "@certa/hedging";
import type { CertaConfig } from "@certa/config";
import type { Adapters } from "@certa/adapters";
import type { PrismaClient } from "@certa/db";
import type { Redis } from "ioredis";
import {
  MemoryRiskReader,
  PrismaParamsStore,
  RedisRateLimiter,
  chainRiskReader,
  createSigner,
  defaultParams,
} from "@certa/quoting";
import { systemClock } from "@certa/adapters";
import type { QuotingDeps } from "./quotes.js";
import type { LockChain } from "./locks.js";

/** Anvil's well-known account 0: a public test key, only ever used on the local chain. */
const ANVIL_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const FEE_ROUTER_ABI = [
  {
    type: "function",
    name: "isActivePartner",
    stateMutability: "view",
    inputs: [{ name: "partnerId", type: "bytes32" }],
    outputs: [{ type: "bool" }],
  },
] as const;

export function quotingFromEnv(
  config: CertaConfig,
  adapters: Adapters,
  db: PrismaClient,
  redis: Redis,
  env: Record<string, string | undefined> = process.env,
): QuotingDeps | null {
  const pricerKey = (env.PRICER_PRIVATE_KEY ||
    (config.env === "local" ? ANVIL_KEY_0 : undefined)) as Hex | undefined;
  const lockManager = config.contracts.LockManager as Address | undefined;
  if (!pricerKey || !lockManager) return null;
  // Mock prices are scripted, not market prices: never sign quotes on them outside local runs.
  if (config.env !== "local" && config.adapters.priceFeed === "mock") {
    throw new Error(
      `Refusing to sign quotes on mock price feeds in ${config.env}: set CERTA_ADAPTER_PRICE_FEED=real.`,
    );
  }
  const feeRouter = config.contracts.FeeRouter as Address | undefined;
  const client = createPublicClient({ transport: http(config.chain.rpcUrl) });
  return {
    engine: {
      config,
      clock: systemClock,
      priceFeeds: adapters.priceFeeds,
      venue: adapters.fxVenue,
      risk: config.contracts.RiskManager ? chainRiskReader(config) : new MemoryRiskReader(config),
      signer: createSigner(pricerKey, config.chain.id, lockManager),
      limiter: new RedisRateLimiter(redis, config.pricing.quotesPerMinutePerKey),
      params: new PrismaParamsStore(db, defaultParams(config)),
    },
    async partnerActive(partnerId) {
      if (!feeRouter) return false;
      return client.readContract({
        address: feeRouter,
        abi: FEE_ROUTER_ABI,
        functionName: "isActivePartner",
        args: [partnerId as Hex],
      });
    },
  };
}

/** The contracts the lock routes use, or null until they are deployed. */
export function lockChainFromConfig(config: CertaConfig): LockChain | null {
  const c = config.contracts;
  const lockManager = c.LockManager as Address | undefined;
  const settlement = c.Settlement as Address | undefined;
  if (!lockManager || !settlement) return null;
  const client = publicClient(config.chain.rpcUrl);
  const chain = defineChain({
    id: config.chain.id,
    name: config.chain.name,
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: [config.chain.rpcUrl] } },
  });
  return {
    chainId: config.chain.id,
    lockManager,
    settlement,
    usdc: config.tokens.USDC.address as Address,
    eurc: config.tokens.EURC.address as Address,
    async send(privateKey, calls) {
      const signer: TxSigner = {
        client,
        account: privateKeyToAccount(privateKey),
        chain,
        rpcUrl: config.chain.rpcUrl,
        minMaxFeePerGas: BigInt(config.chain.minMaxFeePerGasWei),
      };
      const hashes: Hex[] = [];
      for (const call of calls) hashes.push(await sendRaw(signer, call.to, call.data));
      return hashes;
    },
  };
}

/**
 * One already-encoded call, as @certa/hedging's sendTx sends an ABI call: twice Arc's fee
 * floor, waits for the receipt and throws if it reverted.
 */
async function sendRaw(s: TxSigner, to: Address, data: Hex): Promise<Hex> {
  const wallet = createWalletClient({
    account: s.account,
    chain: s.chain,
    transport: http(s.rpcUrl),
  });
  const fees = await s.client.estimateFeesPerGas().catch(() => null);
  const floor = s.minMaxFeePerGas * 2n;
  const maxFeePerGas = fees && fees.maxFeePerGas > floor ? fees.maxFeePerGas : floor;
  const hash = await wallet.sendTransaction({
    account: s.account,
    chain: s.chain,
    to,
    data,
    maxFeePerGas,
    maxPriorityFeePerGas: fees?.maxPriorityFeePerGas ?? 1_000_000_000n,
  });
  const receipt = await s.client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
  return hash;
}
