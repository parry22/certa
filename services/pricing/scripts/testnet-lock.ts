/**
 * Phase 2 acceptance on Arc testnet: quotes signed by the pricing engine are accepted by
 * LockManager; tampered and expired ones are rejected.
 *
 *   pnpm --filter @certa/pricing testnet:lock      (reads PRICER_PRIVATE_KEY from the env)
 *
 * The PRICER key is also the customer here (testnet only: the deployer holds every role).
 * Steps: allowlist the customer, refresh the two pushed price feeds, seed the pool, register a
 * test partner; then quote through the engine (mock feeds at 0.918, the chain's RiskManager),
 * check a tampered and an expired quote revert, and create two locks, one with a 0.5% partner
 * markup. Prints every transaction hash.
 */
import { readFileSync } from "node:fs";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  http,
  keccak256,
  toHex,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadConfig } from "@certa/config";
import { createAdapters, systemClock } from "@certa/adapters";
import { MemoryRateLimiter } from "../src/limits.js";
import { chainRiskReader } from "../src/risk.js";
import { createSigner } from "../src/signer.js";
import { MemoryParamsStore, MemoryQuoteStore, defaultParams } from "../src/stores.js";
import { createQuote, type EngineDeps } from "../src/engine.js";
import { pairIdOf } from "../src/typed-data.js";

const root = new URL("../../../", import.meta.url);
const abiOf = (name: string, file = `${name}.sol`) =>
  (
    JSON.parse(readFileSync(new URL(`contracts/out/${file}/${name}.json`, root), "utf8")) as {
      abi: Abi;
    }
  ).abi;

const key = process.env.PRICER_PRIVATE_KEY as Hex | undefined;
if (!key) throw new Error("Set PRICER_PRIVATE_KEY (the testnet deployer key holds PRICER).");
const config = loadConfig({ ...process.env, CERTA_ENV: "sandbox" } as NodeJS.ProcessEnv);
if (config.chain.id !== 5042002) throw new Error("This script only runs on Arc testnet.");
const c = config.contracts as Record<string, Address>;
const account = privateKeyToAccount(key);
const pub = createPublicClient({ transport: http(config.chain.rpcUrl) });
const wallet = createWalletClient({ account, transport: http(config.chain.rpcUrl) });
const gas = { maxFeePerGas: 40_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n };
const chain = {
  id: 5042002,
  name: "Arc testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [config.chain.rpcUrl] } },
} as const;

const LM = abiOf("LockManager");
const POOL = abiOf("CertaPool");
const FEED = abiOf("PushedPriceFeed", "PushedPriceFeed.sol");
const ROUTER = abiOf("FeeRouter");
const ERC20 = [
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [{ type: "address" }, { type: "uint256" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

async function send(
  label: string,
  address: Address,
  abi: Abi,
  functionName: string,
  args: unknown[],
) {
  const hash = await wallet.writeContract({ address, abi, functionName, args, chain, ...gas });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${label} failed: ${hash}`);
  console.log(`  ${label.padEnd(28)} ${hash}`);
  return receipt;
}

async function expectRevert(label: string, args: unknown[], expected: string) {
  try {
    await pub.simulateContract({
      account,
      address: c.LockManager!,
      abi: LM,
      functionName: "createLock",
      args,
    });
    throw new Error(`${label}: createLock did not revert`);
  } catch (e) {
    const r =
      e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    const name = r instanceof ContractFunctionRevertedError ? r.data?.errorName : undefined;
    if (name !== expected)
      throw new Error(`${label}: expected ${expected}, got ${name ?? String(e)}`, { cause: e });
    console.log(`  ${label.padEnd(28)} rejected: ${name}`);
  }
}

const { priceFeeds, fxVenue } = createAdapters({
  ...config,
  adapters: { ...config.adapters, priceFeed: "mock", fxVenue: "mock" },
});
const deps: EngineDeps = {
  config,
  clock: systemClock,
  priceFeeds,
  venue: fxVenue,
  risk: chainRiskReader(config),
  signer: createSigner(key, config.chain.id, c.LockManager!),
  limiter: new MemoryRateLimiter(100),
  params: new MemoryParamsStore(defaultParams(config)),
  quotes: new MemoryQuoteStore(),
};
const PARTNER = keccak256(toHex("certa-testnet-partner"));

console.log(
  `Arc testnet · LockManager ${c.LockManager} · signer and customer ${account.address}\n`,
);
console.log("Prepare");
if (
  !(await pub.readContract({
    address: c.LockManager!,
    abi: LM,
    functionName: "kybApproved",
    args: [account.address],
  }))
) {
  await send("setKyb", c.LockManager!, LM, "setKyb", [[account.address], true]);
}
await send("push primary feed 0.918", c.PriceFeedPrimary!, FEED, "push", [91_800_000n]);
await send("push secondary feed 0.918", c.PriceFeedSecondary!, FEED, "push", [91_800_000n]);
const poolAssets = (await pub.readContract({
  address: c.CertaPool!,
  abi: POOL,
  functionName: "totalAssets",
})) as bigint;
if (poolAssets < 1_000_000n) {
  await send(
    "approve pool",
    config.tokens.USDC.address as Address,
    ERC20 as unknown as Abi,
    "approve",
    [c.CertaPool, 1_000_000n],
  );
  await send("seed pool 1 USDC", c.CertaPool!, POOL, "deposit", [1_000_000n, account.address]);
}
await send("register test partner", c.FeeRouter!, ROUTER, "setPartner", [
  PARTNER,
  account.address,
  0,
  true,
]);

const toArgs = (q: Awaited<ReturnType<typeof createQuote>>) =>
  [
    {
      customer: q.customer,
      receiver: q.receiver,
      pairId: pairIdOf("USDC/EURC"),
      side: q.side === "sell_base" ? 0 : 1,
      deliverAmount: BigInt(q.deliverAmount),
      receiveAmount: BigInt(q.receiveAmount),
      rate: BigInt(q.rateScaled),
      fee: BigInt(q.fee.amount),
      partnerMarkup: BigInt(q.partnerMarkup),
      deposit: BigInt(q.deposit),
      maturity: BigInt(q.maturity),
      expiry: BigInt(q.expiry),
      nonce: BigInt(q.nonce),
      partnerId: q.partnerId as Hex,
    },
    q.eip712.signature as Hex,
  ] as const;

const request = {
  pair: "USDC/EURC",
  side: "sell_base",
  usdcNotional: "2000000",
  tenorSeconds: 3600,
  customer: account.address,
};

console.log("\nRejected");
const q1 = await createQuote(deps, "testnet-script", request);
const [m1, s1] = toArgs(q1);
await expectRevert(
  "tampered receiveAmount",
  [{ ...m1, receiveAmount: m1.receiveAmount + 1n }, s1],
  "InvalidSignature",
);
const past = BigInt(Math.floor(Date.now() / 1000) - 60);
const expiredMsg = { ...m1, expiry: past, nonce: m1.nonce + 1n };
const expiredSig = (await deps.signer.sign(expiredMsg)).signature;
await expectRevert("expired quote", [expiredMsg, expiredSig], "QuoteExpired");

console.log("\nAccepted");
for (const [label, body] of [
  ["1-hour lock", request],
  ["1-hour lock, 0.5% markup", { ...request, partnerId: PARTNER, spreadPercent: "0.5" }],
] as const) {
  const q = await createQuote(deps, "testnet-script", body);
  const [m, s] = toArgs(q);
  const pull = m.deposit + m.fee + m.partnerMarkup;
  await send(
    `approve ${label}`,
    config.tokens.USDC.address as Address,
    ERC20 as unknown as Abi,
    "approve",
    [c.LockManager, pull],
  );
  const receipt = await send(`createLock (${label})`, c.LockManager!, LM, "createLock", [m, s]);
  const created = receipt.logs
    .map((l) => {
      try {
        return decodeEventLog({ abi: LM, data: l.data, topics: l.topics });
      } catch {
        return null;
      }
    })
    .find((e) => e?.eventName === "LockCreated");
  const id = (created?.args as { lockId?: bigint } | undefined)?.lockId;
  console.log(
    `    lock ${id} · rate ${q.rate} · receive ${Number(q.receiveAmount) / 1e6} EURC · fee ${Number(q.fee.amount) / 1e6} · markup ${Number(q.partnerMarkup) / 1e6} USDC`,
  );
}
console.log("\nDone: signed quotes accepted, tampered and expired rejected.");
