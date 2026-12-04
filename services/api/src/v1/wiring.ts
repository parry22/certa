/**
 * Builds the /v1 quote engine (as the pricing service does, P1) and the lock contracts from
 * the environment.
 */
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  encodeFunctionData,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  LOCK_MANAGER_EVENTS,
  alerterFromEnv,
  isWindowLockId,
  publicClient,
  type TxSigner,
} from "@certa/hedging";
import { mockPricesAllowed, type CertaConfig } from "@certa/config";
import type { Adapters, EmailSender } from "@certa/adapters";
import type { PrismaClient } from "@certa/db";
import type { Redis } from "ioredis";
import {
  MemoryRiskReader,
  PrismaParamsStore,
  RedisRateLimiter,
  chainRiskReader,
  createSigner,
  createWindowCancelSigner,
  defaultParams,
  readTransport,
} from "@certa/quoting";
import { systemClock } from "@certa/adapters";
import type { QuotingDeps } from "./quotes.js";
import { WINDOW_LOCK_ABI, type LockChain } from "./locks.js";
import {
  faucetAmountsFromEnv,
  faucetFloorsFromEnv,
  redisAlertGate,
  type FaucetAlerts,
  type SandboxChain,
} from "./sandbox.js";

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
  // Mock prices are scripted, not market prices: sign quotes on them only where no real money
  // exists (local runs and the sandbox deployment on Arc testnet; decision 2026-12-03).
  if (config.adapters.priceFeed === "mock" && !mockPricesAllowed(config)) {
    throw new Error(
      `Refusing to sign quotes on mock price feeds in ${config.env} (deployment ${config.deployment}, chain ${config.chain.id}): only local runs and the sandbox deployment on Arc testnet may. Set CERTA_ADAPTER_PRICE_FEED=real.`,
    );
  }
  const feeRouter = config.contracts.FeeRouter as Address | undefined;
  // Window locks (2026-12-04): the same PRICER key signs under WindowLockManager's domain.
  const windowLockManager = config.contracts.WindowLockManager as Address | undefined;
  const client = createPublicClient({ transport: readTransport(config.chain) });
  return {
    ...(windowLockManager
      ? {
          windowCancelSigner: createWindowCancelSigner(
            pricerKey,
            config.chain.id,
            windowLockManager,
          ),
        }
      : {}),
    engine: {
      config,
      clock: systemClock,
      priceFeeds: adapters.priceFeeds,
      venue: adapters.fxVenue,
      risk: config.contracts.RiskManager ? chainRiskReader(config) : new MemoryRiskReader(config),
      signer: createSigner(pricerKey, config.chain.id, lockManager, windowLockManager),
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
const NONCE_ABI = parseAbi(["function quoteNonceUsed(uint256 nonce) view returns (bool)"]);

export function lockChainFromConfig(config: CertaConfig): LockChain | null {
  const c = config.contracts;
  const lockManager = c.LockManager as Address | undefined;
  const settlement = c.Settlement as Address | undefined;
  if (!lockManager || !settlement) return null;
  const windowLockManager = c.WindowLockManager as Address | undefined;
  const windowSettlement = c.WindowSettlement as Address | undefined;
  const client = publicClient(config.chain.rpcUrl);
  const chain = defineChain({
    id: config.chain.id,
    name: config.chain.name,
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: [config.chain.rpcUrl] } },
  });
  const nonceUsed = (address: Address, nonce: bigint) =>
    client.readContract({ address, abi: NONCE_ABI, functionName: "quoteNonceUsed", args: [nonce] });
  return {
    chainId: config.chain.id,
    lockManager,
    settlement,
    ...(windowLockManager && windowSettlement ? { windowLockManager, windowSettlement } : {}),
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
    async time() {
      return (await client.getBlock({ blockTag: "latest" })).timestamp;
    },
    ...(windowLockManager
      ? {
          async windowRemainder(onchainId: bigint) {
            const l = await client.readContract({
              address: windowLockManager,
              abi: WINDOW_LOCK_ABI,
              functionName: "getLock",
              args: [onchainId],
            });
            return {
              usdcNotional: l.usdcNotional,
              deliverAmount: l.deliverAmount,
              receiveAmount: l.receiveAmount,
              deposit: l.deposit,
              rate: l.rate,
            };
          },
        }
      : {}),
    // Each manager has its own nonces: a quote is used once either has taken it.
    quoteNonceUsed: async (nonce) =>
      (await nonceUsed(lockManager, nonce)) ||
      (windowLockManager ? await nonceUsed(windowLockManager, nonce) : false),
    async lockCreatedIn(tx, nonce) {
      const receipt = await client.getTransactionReceipt({ hash: tx });
      if (receipt.status !== "success") return null;
      // LockManager's, or WindowLockManager's for a window quote (the same LockCreated event).
      const created =
        lockCreatedLog(receipt.logs, lockManager, nonce) ??
        (windowLockManager ? lockCreatedLog(receipt.logs, windowLockManager, nonce) : null);
      if (created === null) return null;
      const block = await client.getBlock({ blockHash: receipt.blockHash });
      return { onchainId: created, confirmedAt: new Date(Number(block.timestamp) * 1000) };
    },
  };
}

/** LockManager's id for the lock created from quote `nonce` among `logs`, or null. */
export function lockCreatedLog(
  logs: ReadonlyArray<{ address: Address; data: Hex; topics: readonly Hex[] }>,
  lockManager: Address,
  nonce: bigint,
): bigint | null {
  for (const l of logs) {
    if (l.address.toLowerCase() !== lockManager.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({
        abi: LOCK_MANAGER_EVENTS,
        data: l.data,
        topics: l.topics as [Hex, ...Hex[]],
      });
      if (ev.eventName === "LockCreated" && ev.args.quoteNonce === nonce) return ev.args.lockId;
    } catch {
      // Another LockManager event, or not one at all.
    }
  }
  return null;
}

const SANDBOX_ABI = parseAbi([
  "function advanceMaturity(uint256 lockId, uint64 newMaturity)",
  "function graceFor(uint64 createdAt) view returns (uint64)",
  "function balanceOf(address account) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function setPartner(bytes32 partnerId, address payout, uint16 shareBps, bool active)",
]);

/**
 * The sandbox's chain (Phase 5): time travel on SandboxLockManager from
 * SANDBOX_TIME_TRAVEL_PRIVATE_KEY, and the faucet wallet FAUCET_PRIVATE_KEY. Both fall back to
 * anvil's public key 0 on the local chain. Null outside local and sandbox.
 *
 * Partner activation (FeeRouter.setPartner) needs FeeRouter's admin role on the sandbox
 * deployment. The hosted sandbox holds it in SANDBOX_PARTNER_ADMIN_PRIVATE_KEY (granted by
 * DeploySandbox with SANDBOX_PARTNER_ADMIN, or GrantSandboxPartnerAdmin for an existing
 * deployment); a local run falls back to anvil's key 0, which deployed the contracts. Never on
 * a main deployment: its FeeRouter admin is a person.
 */
export function sandboxChainFromConfig(
  config: CertaConfig,
  env: Record<string, string | undefined> = process.env,
): SandboxChain | null {
  if (config.env !== "local" && config.env !== "sandbox") return null;
  const c = config.contracts;
  const settlement = c.Settlement as Address | undefined;
  const lockManager = c.LockManager as Address | undefined;
  const windowLockManager = c.WindowLockManager as Address | undefined;
  const keyOf = (name: string) =>
    (env[name] || (config.env === "local" ? ANVIL_KEY_0 : undefined)) as Hex | undefined;
  const timeKey = keyOf("SANDBOX_TIME_TRAVEL_PRIVATE_KEY");
  const faucetKey = keyOf("FAUCET_PRIVATE_KEY");
  if (!settlement || !lockManager || !faucetKey) return null;
  const client = publicClient(config.chain.rpcUrl);
  const chain = defineChain({
    id: config.chain.id,
    name: config.chain.name,
    nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: [config.chain.rpcUrl] } },
  });
  const signer = (key: Hex): TxSigner => ({
    client,
    account: privateKeyToAccount(key),
    chain,
    rpcUrl: config.chain.rpcUrl,
    minMaxFeePerGas: BigInt(config.chain.minMaxFeePerGasWei),
  });
  const faucet = signer(faucetKey);
  const feeRouter = c.FeeRouter as Address | undefined;
  const adminKey =
    config.deployment === "sandbox" && feeRouter
      ? (((env.SANDBOX_PARTNER_ADMIN_PRIVATE_KEY || undefined) as Hex | undefined) ??
        (config.env === "local" ? timeKey : undefined))
      : undefined;
  const token = (t: "USDC" | "EURC") => config.tokens[t].address as Address;
  const balance = (t: "USDC" | "EURC") =>
    client.readContract({
      address: token(t),
      abi: SANDBOX_ABI,
      functionName: "balanceOf",
      args: [faucet.account.address],
    });
  return {
    async time() {
      return (await client.getBlock({ blockTag: "latest" })).timestamp;
    },
    async graceFor(createdAt) {
      return client.readContract({
        address: settlement,
        abi: SANDBOX_ABI,
        functionName: "graceFor",
        args: [createdAt],
      });
    },
    advanceMaturity:
      config.deployment === "sandbox" && timeKey
        ? async (onchainId, maturity) => {
            // A window lock travels on SandboxWindowLockManager, which moves its window too.
            const manager = isWindowLockId(onchainId) ? windowLockManager : lockManager;
            if (!manager) throw new Error("No WindowLockManager is configured for window locks.");
            return sendRaw(
              signer(timeKey),
              manager,
              encodeFunctionData({
                abi: SANDBOX_ABI,
                functionName: "advanceMaturity",
                args: [onchainId, maturity],
              }),
            );
          }
        : null,
    async faucetBalances() {
      const [usdc, eurc] = await Promise.all([balance("USDC"), balance("EURC")]);
      return { usdc, eurc };
    },
    faucetAddress: faucet.account.address,
    faucetAmounts: faucetAmountsFromEnv(env),
    activatePartner:
      adminKey && feeRouter
        ? (partnerId, payout) =>
            sendRaw(
              signer(adminKey),
              feeRouter,
              encodeFunctionData({
                abi: SANDBOX_ABI,
                functionName: "setPartner",
                args: [partnerId, payout, 0, true],
              }),
            )
        : null,
    faucetSend(t, to, amount) {
      return sendRaw(
        faucet,
        token(t),
        encodeFunctionData({ abi: SANDBOX_ABI, functionName: "transfer", args: [to, amount] }),
      );
    },
  };
}

/**
 * The faucet's low-balance alerts: the floors from SANDBOX_FAUCET_LOW_*_MINOR, sent through the
 * risk alerts' channels (SLACK_WEBHOOK_URL, ALERT_EMAIL_TO), once per asset per 6 hours across
 * every API process (the gate is in Redis).
 */
export function faucetAlertsFromEnv(
  config: CertaConfig,
  email: EmailSender,
  redis: Redis,
  log: (msg: string, err?: unknown) => void,
  env: Record<string, string | undefined> = process.env,
): FaucetAlerts {
  const alerter = alerterFromEnv(env, { email, environment: config.env, log });
  return {
    floors: faucetFloorsFromEnv(env),
    gate: redisAlertGate(redis),
    send: (subject, text) => alerter.notice(subject, text),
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
