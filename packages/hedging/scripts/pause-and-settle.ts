/**
 * Phase 3 acceptance on a local Arc chain: pausing stops new locks, and every existing lock
 * still settles exactly.
 *
 *   1. Create three locks with PRICER-signed quotes: sell $20K, buy $10K, sell $5K.
 *   2. Index them; the hedger hedges the net (customers net sell $15K → short $15K).
 *   3. Both mock price feeds go stale; the risk monitor raises a hard breach and pauses
 *      RiskManager on-chain with the RISK key. A new createLock reverts NewLocksPaused.
 *   4. At maturity the two first locks settle: each customer gets exactly the locked amount
 *      and the deposit back. After the grace period the third is defaulted: the pool takes
 *      the deposit.
 *   5. The indexer mirrors the closes, the hedger closes the hedge to zero, and
 *      reconciliation finds chain, database and venues in agreement.
 *
 * Needs: the local chain (`pnpm dev`, or `pnpm --filter @certa/contracts dev`: arc-anvil on
 * :8545), `pnpm contracts:deploy:local`, and the local Postgres (`pnpm infra:up`). Every database write runs in one transaction that is
 * rolled back, and the chain is reverted to a snapshot taken at the start, so the script
 * leaves nothing behind and can run again.
 *
 * Run: pnpm --filter @certa/hedging chain:pause-and-settle
 */
import {
  MockEmail,
  MockVenue,
  Scenario,
  SimClock,
  MockPriceFeed,
  MOCK_BASE_RATES,
} from "@certa/adapters";
import { loadConfig } from "@certa/config";
import { createDb } from "@certa/db";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  Alerter,
  ChainPauser,
  Hedger,
  HedgeLoop,
  Indexer,
  Ledger,
  MarginManager,
  MemoryMarginSource,
  MemoryPairLock,
  OnchainState,
  PnlTracker,
  PrismaBufferControl,
  PrismaHedgeStore,
  PrismaLedgerStore,
  PrismaLockSource,
  PrismaReconciliationStore,
  PrismaRiskEventStore,
  Reconciler,
  RiskLoop,
  RiskMonitor,
  RpcLogSource,
  ServiceRiskActions,
  chainAddresses,
  pairIdOf,
  riskOptions,
  type Db,
} from "../src/index.js";

const RPC = process.env.LOCAL_RPC_URL ?? "http://127.0.0.1:8545";
const GWEI = 1_000_000_000n;
const FEES = { maxFeePerGas: 40n * GWEI, maxPriorityFeePerGas: GWEI };
/**
 * Key 0 is anvil's public account 0: admin and ops on local deploys (PRICER, RISK, KEEPER,
 * TREASURY). Customers get fresh keys each run: Arc's USDC blocklist, inherited from the
 * testnet fork, blocks some of anvil's other well-known accounts.
 */
const KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  generatePrivateKey(),
  generatePrivateKey(),
  generatePrivateKey(),
] as const;
type Key = Hex;
const ops = privateKeyToAccount(KEYS[0]);
const alice = privateKeyToAccount(KEYS[1]);
const bob = privateKeyToAccount(KEYS[2]);
const carol = privateKeyToAccount(KEYS[3]);
const EURC_BALANCE_SLOT = 9n; // Circle FiatToken: balanceAndBlacklistStates

const QUOTE =
  "struct Quote { address customer; address receiver; bytes32 pairId; uint8 side; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 fee; uint256 partnerMarkup; uint256 deposit; uint64 maturity; uint64 expiry; uint256 nonce; bytes32 partnerId; }";
const LM = parseAbi([
  QUOTE,
  "struct Lock { address customer; address receiver; bytes32 pairId; uint8 side; uint8 status; uint64 createdAt; uint64 maturity; address deliverToken; address receiveToken; uint256 deliverAmount; uint256 receiveAmount; uint256 rate; uint256 usdcNotional; uint256 deposit; uint256 reserve; bytes32 partnerId; }",
  "function setKyb(address[] accounts, bool approved)",
  "function hashQuote(Quote q) view returns (bytes32)",
  "function createLock(Quote q, bytes signature) returns (uint256)",
  "function params() view returns (uint64 minTenor, uint64 maxTenor, uint16 minDepositBps, uint16 maxDepositBps, uint16 reserveBps, uint16 maxFeeBps, uint16 maxQuoteDeviationBps, uint16 maxMarkupBps)",
  "function pairs(bytes32) view returns (address base, address quote, bool enabled)",
  "function getLock(uint256 lockId) view returns (Lock)",
  "function nextLockId() view returns (uint256)",
  "error NewLocksPaused()",
]);
const ERC20 = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
]);
const POOL = parseAbi(["function deposit(uint256 assets, address receiver) returns (uint256)"]);
const SETTLEMENT = parseAbi([
  "function fundFloat(address token, uint256 amount)",
  "function settle(uint256 lockId)",
  "function settleDefault(uint256 lockId)",
  "function graceFor(uint64 createdAt) view returns (uint64)",
]);
const FEED = parseAbi(["function push(int256 answer)"]);

const config = loadConfig({ ...process.env, CERTA_ENV: "local" });
if (config.chain.id !== 31337) throw new Error("This script runs on the local chain only (31337).");
const A = chainAddresses(config.contracts);
const c = config.contracts as Record<string, Address>;
const chain = defineChain({
  id: 31337,
  name: "Arc local",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});
const pub = createPublicClient({ chain, transport: http(RPC) });
const USDC = config.tokens.USDC.address as Address;

let failures = 0;
function check(ok: boolean, what: string) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) failures++;
}

async function send(
  from: Key,
  address: Address,
  abi: readonly unknown[],
  functionName: string,
  args: readonly unknown[],
) {
  const wallet = createWalletClient({
    account: privateKeyToAccount(from),
    chain,
    transport: http(RPC),
  });
  const hash = await wallet.writeContract({
    address,
    abi: abi as never,
    functionName: functionName as never,
    args: args as never,
    ...FEES,
  } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted (${hash})`);
  return r;
}

const rpc = (method: string, params: unknown[]) =>
  pub.request({ method: method as never, params: params as never });
async function chainNow(): Promise<bigint> {
  return (await pub.getBlock()).timestamp;
}
async function warpTo(ts: bigint) {
  await rpc("evm_setNextBlockTimestamp", [Number(ts)]);
  await rpc("evm_mine", []);
}
async function setEurc(eurc: Address, who: Address, amount: bigint) {
  const { keccak256, encodeAbiParameters, toHex, pad } = await import("viem");
  const slot = keccak256(
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [who, EURC_BALANCE_SLOT]),
  );
  await rpc("anvil_setStorageAt", [eurc, slot, pad(toHex(amount), { size: 32 })]);
}
const balance = (token: Address, who: Address) =>
  pub.readContract({ address: token, abi: ERC20, functionName: "balanceOf", args: [who] });

async function main() {
  const PAIR = pairIdOf("USDC/EURC");
  const [, eurc] = await pub.readContract({
    address: A.LockManager,
    abi: LM,
    functionName: "pairs",
    args: [PAIR],
  });
  const params = await pub.readContract({
    address: A.LockManager,
    abi: LM,
    functionName: "params",
  });
  const minTenor = params[0];
  const startBlock = await pub.getBlockNumber();
  const firstId = await pub.readContract({
    address: A.LockManager,
    abi: LM,
    functionName: "nextLockId",
  });
  if (firstId !== 1n) {
    throw new Error(
      "Run on a fresh deploy: restart the local chain and run `pnpm contracts:deploy:local`.",
    );
  }

  // ---- 1. Setup and three locks
  // USDC is Arc's native token (18 decimals natively, 6 through the ERC-20 view): $10M each.
  for (const a of [ops, alice, bob, carol]) {
    await rpc("anvil_setBalance", [a.address, `0x${(10_000_000n * 10n ** 18n).toString(16)}`]);
  }
  await send(KEYS[0], A.LockManager, LM, "setKyb", [
    [alice.address, bob.address, carol.address],
    true,
  ]);
  await send(KEYS[0], c.PriceFeedPrimary!, FEED, "push", [91_800_000n]);
  await send(KEYS[0], c.PriceFeedSecondary!, FEED, "push", [91_800_000n]);
  await send(KEYS[0], USDC, ERC20, "approve", [A.CertaPool, 100_000_000_000n]);
  await send(KEYS[0], A.CertaPool, POOL, "deposit", [100_000_000_000n, ops.address]);
  await setEurc(eurc, ops.address, 1_000_000_000_000n);
  await setEurc(eurc, bob.address, 100_000_000_000n);
  await send(KEYS[0], eurc, ERC20, "approve", [c.Settlement!, 100_000_000_000n]);
  await send(KEYS[0], c.Settlement!, SETTLEMENT, "fundFloat", [eurc, 100_000_000_000n]);

  const now = await chainNow();
  const maturity = now + minTenor + 120n;
  let nonce = now * 1000n;
  const RATE = 918_000_000_000_000_000n;
  async function lock(key: Key, side: 0 | 1, usdc: bigint) {
    const customer = privateKeyToAccount(key).address;
    const eurcAmt = (usdc * RATE) / 10n ** 18n;
    const q = {
      customer,
      receiver: customer,
      pairId: PAIR,
      side,
      deliverAmount: side === 0 ? usdc : eurcAmt,
      receiveAmount: side === 0 ? eurcAmt : usdc,
      rate: RATE,
      fee: (usdc * 30n) / 10_000n,
      partnerMarkup: 0n,
      deposit: (usdc * 500n) / 10_000n,
      maturity,
      expiry: now + 600n,
      nonce: nonce++,
      partnerId: `0x${"0".repeat(64)}` as Hex,
    };
    const digest = await pub.readContract({
      address: A.LockManager,
      abi: LM,
      functionName: "hashQuote",
      args: [q],
    });
    const sig = await ops.sign({ hash: digest });
    await send(key, USDC, ERC20, "approve", [A.LockManager, q.deposit + q.fee]);
    await send(key, A.LockManager, LM, "createLock", [q, sig]);
    return q;
  }
  const qA = await lock(KEYS[1], 0, 20_000_000_000n); // alice sells $20K
  const qB = await lock(KEYS[2], 1, 10_000_000_000n); // bob buys $10K
  await lock(KEYS[3], 0, 5_000_000_000n); // carol sells $5K, will default
  console.log("created locks 1–3, maturity", new Date(Number(maturity) * 1000).toISOString());

  // ---- 2–5 run with the engine, inside one database transaction that is rolled back.
  const db = createDb(config.databaseUrl);
  const ROLLBACK = new Error("rollback");
  try {
    await db.$transaction(
      async (tx) => {
        await run(tx as Db, { startBlock, qA, qB, eurc, maturity });
        throw ROLLBACK;
      },
      { timeout: 300_000, maxWait: 10_000 },
    );
  } catch (err) {
    if (err !== ROLLBACK) throw err;
  } finally {
    await db.$disconnect();
  }
}

async function run(
  tx: Db,
  ctx: {
    startBlock: bigint;
    qA: { deliverAmount: bigint; receiveAmount: bigint; deposit: bigint };
    qB: { deliverAmount: bigint; receiveAmount: bigint; deposit: bigint };
    eurc: Address;
    maturity: bigint;
  },
) {
  const clock = new SimClock(new Date(Number(await chainNow()) * 1000));
  const scenario = new Scenario(clock, [
    "feed chainlink stale at minute 1",
    "feed stablefx stale at minute 1",
  ]);
  const feeds = [
    new MockPriceFeed(scenario, "chainlink", MOCK_BASE_RATES),
    new MockPriceFeed(scenario, "stablefx", MOCK_BASE_RATES),
  ];
  const venues = [
    new MockVenue(scenario, feeds[0]!, { name: "mock-venue", fundingBps: 0 }),
    new MockVenue(scenario, feeds[0]!, {
      name: "mock-venue-b",
      feeBps: 3n,
      fundingBps: 0,
      midOffsetBps: 1n,
    }),
  ];
  const locks = new PrismaLockSource(tx, 31337);
  const store = new PrismaHedgeStore(tx);
  const h = config.hedging;
  const hedger = new Hedger({
    venues,
    locks,
    store,
    clock,
    options: {
      thresholdMinor: BigInt(h.rebalanceThresholdUsdcMinor),
      maxChildMinor: BigInt(h.maxChildOrderUsdcMinor),
      slippageCapBps: h.slippageCapBps,
    },
  });
  const margin = new MarginManager({
    venues,
    source: new MemoryMarginSource(1_000_000_000_000n),
    store,
    clock,
    pairs: ["USDC/EURC"],
    options: {
      floorBps: h.marginFloorBps,
      targetBps: h.marginTargetBps,
      ceilingBps: h.marginCeilingBps,
      minMarginMinor: BigInt(h.minVenueMarginUsdcMinor),
    },
  });
  const quiet = { info: () => {}, error: (o: object, m: string) => console.error(m, o) };
  const hedge = new HedgeLoop({
    hedger,
    margin,
    pairs: ["USDC/EURC"],
    lock: new MemoryPairLock(),
    clock,
    log: quiet,
    sweepMs: 10_000,
    snapshotMs: 60_000,
  });
  const indexer = new Indexer({
    db: tx,
    transact: (fn) => fn(tx),
    source: new RpcLogSource(pub),
    chainId: 31337,
    lockManager: A.LockManager,
    startBlock: ctx.startBlock,
    confirmations: 0n,
    batchBlocks: 2_000n,
    onLockEvent: async (pair) => {
      await hedge.onLockEvent(pair);
    },
  });

  // ---- 2. Index and hedge
  await indexer.poll();
  await hedge.sweep();
  const s1 = await hedger.state("USDC/EURC");
  check((await locks.active()).length === 3, "indexer mirrored 3 active locks");
  check(
    s1.net === 15_000_000_000n && s1.position === -15_000_000_000n,
    `hedged the net: net $${s1.net / 1_000_000n}, venue position $${s1.position / 1_000_000n}`,
  );

  // ---- 3. Shock: both feeds stale → hard breach → on-chain pause
  const onchain = new OnchainState(pub, A, 31337);
  const events = new PrismaRiskEventStore(tx);
  const email = new MockEmail();
  const actions = new ServiceRiskActions({
    alerter: new Alerter({
      email,
      emailTo: ["oncall@example.test"],
      environment: "local",
      log: () => {},
    }),
    buffers: new PrismaBufferControl(
      tx,
      { model: config.pricing.model, feeTiers: config.fees.tiers },
      config.riskMonitor.bufferMultiplier,
    ),
    pause: () =>
      new ChainPauser(
        pub,
        ops,
        chain,
        RPC,
        A.RiskManager,
        BigInt(config.chain.minMaxFeePerGasWei),
      ).pause(),
    log: quiet,
  });
  const monitor = new RiskMonitor({ events, actions, options: riskOptions(config.riskMonitor) });
  const risk = new RiskLoop({
    snapshot: {
      clock,
      pairs: ["USDC/EURC"],
      hedger,
      margin,
      venues,
      feeds,
      feedLimits: {
        maxStalenessSeconds: config.pricing.maxFeedStalenessSeconds,
        maxDeviationBps: config.pricing.maxFeedDeviationBps,
        maxClockSkewSeconds: 5,
      },
      pool: onchain,
      locks,
      pnl: new PnlTracker(venues),
    },
    monitor,
    ledger: new Ledger(new PrismaLedgerStore(tx)),
    locks,
    failedTopUps: async () => hedge.lastFailedTopUps,
    log: quiet,
    intervalMs: 10_000,
  });
  const staleAt = clock.now().getTime() + 60_000 + config.pricing.maxFeedStalenessSeconds * 1000;
  let pausedAt: number | null = null;
  for (let i = 0; i < 30 && pausedAt === null; i++) {
    await risk.tick();
    if (await onchain.paused()) pausedAt = clock.now().getTime();
    else clock.advance(10_000);
  }
  check(pausedAt !== null, "risk monitor paused RiskManager on-chain");
  check(
    pausedAt !== null && pausedAt - staleAt <= 30_000,
    `detected within 30 s of both feeds passing the staleness limit (${pausedAt === null ? "never" : `${(pausedAt - staleAt) / 1000} s`})`,
  );
  const hard = (await events.openEvents()).find((e) => e.rule === "feeds" && e.severity === "hard");
  check(hard !== undefined, "hard risk event recorded: feeds, all sources unusable");
  check(
    email.outbox.some((m) => m.subject.includes("Risk hard")),
    "on-call alerted by email",
  );
  const bufferRow = await tx.pricingParamVersion.findFirst({ orderBy: { version: "desc" } });
  check(
    bufferRow?.actor === "risk-monitor" &&
      (bufferRow.params as { model: { bufferK: string } }).model.bufferK === "0.2",
    "quote buffer widened to k = 0.2 by risk-monitor",
  );

  // A new, correctly signed lock is refused while paused.
  try {
    const probe = {
      customer: alice.address,
      receiver: alice.address,
      pairId: pairIdOf("USDC/EURC"),
      side: 0,
      deliverAmount: 1_000_000_000n,
      receiveAmount: 918_000_000n,
      rate: 918_000_000_000_000_000n,
      fee: 3_000_000n,
      partnerMarkup: 0n,
      deposit: 50_000_000n,
      maturity: ctx.maturity + 3_600n,
      expiry: (await chainNow()) + 600n,
      nonce: 999_999n,
      partnerId: `0x${"0".repeat(64)}` as Hex,
    } as const;
    const digest = await pub.readContract({
      address: A.LockManager,
      abi: LM,
      functionName: "hashQuote",
      args: [probe],
    });
    await send(KEYS[1], USDC, ERC20, "approve", [A.LockManager, probe.deposit + probe.fee]);
    await pub.simulateContract({
      account: alice.address,
      address: A.LockManager,
      abi: LM,
      functionName: "createLock",
      args: [probe, await ops.sign({ hash: digest })],
    });
    check(false, "createLock reverts NewLocksPaused");
  } catch (e) {
    const revert =
      e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    const name =
      revert instanceof ContractFunctionRevertedError
        ? revert.data?.errorName
        : String(e).slice(0, 120);
    check(name === "NewLocksPaused", `createLock reverts NewLocksPaused (got ${name})`);
  }

  // ---- 4. Settle two locks exactly, default the third
  await warpTo(ctx.maturity);
  await send(KEYS[1], USDC, ERC20, "approve", [c.Settlement!, ctx.qA.deliverAmount]);
  await send(KEYS[2], ctx.eurc, ERC20, "approve", [c.Settlement!, ctx.qB.deliverAmount]);
  const aEurc0 = await balance(ctx.eurc, alice.address);
  const aUsdc0 = await balance(USDC, alice.address);
  const bUsdc0 = await balance(USDC, bob.address);
  const bEurc0 = await balance(ctx.eurc, bob.address);
  // The keeper settles, so the customers pay no gas and their balances move by exactly the lock.
  await send(KEYS[0], c.Settlement!, SETTLEMENT, "settle", [1n]);
  await send(KEYS[0], c.Settlement!, SETTLEMENT, "settle", [2n]);
  check(
    (await balance(ctx.eurc, alice.address)) - aEurc0 === ctx.qA.receiveAmount,
    `lock 1 (sell $20K): alice received exactly ${ctx.qA.receiveAmount} EURC minor units`,
  );
  check(
    aUsdc0 - (await balance(USDC, alice.address)) === ctx.qA.deliverAmount - ctx.qA.deposit,
    "lock 1: alice delivered $20K and got her $1K deposit back",
  );
  check(
    (await balance(USDC, bob.address)) - bUsdc0 === ctx.qB.receiveAmount + ctx.qB.deposit,
    "lock 2 (buy $10K): bob received exactly $10K plus his $500 deposit",
  );
  check(
    bEurc0 - (await balance(ctx.eurc, bob.address)) === ctx.qB.deliverAmount,
    `lock 2: bob delivered exactly ${ctx.qB.deliverAmount} EURC minor units`,
  );

  const lock3 = await pub.readContract({
    address: A.LockManager,
    abi: LM,
    functionName: "getLock",
    args: [3n],
  });
  const grace = await pub.readContract({
    address: c.Settlement!,
    abi: SETTLEMENT,
    functionName: "graceFor",
    args: [lock3.createdAt],
  });
  await warpTo(lock3.maturity + grace);
  const pool0 = await balance(USDC, A.CertaPool);
  await send(KEYS[0], c.Settlement!, SETTLEMENT, "settleDefault", [3n]);
  check(
    (await balance(USDC, A.CertaPool)) - pool0 === lock3.deposit,
    `lock 3 defaulted: the pool took the $${lock3.deposit / 1_000_000n} deposit`,
  );
  check(await onchain.paused(), "still paused after settling (settlement never needed an unpause)");

  // ---- 5. Mirror the closes, close the hedge, reconcile
  await indexer.poll();
  const statuses = (await locks.all()).map((l) => `${l.key}=${l.status}`).sort();
  check(
    statuses.join(",") === "31337:1=settled,31337:2=settled,31337:3=defaulted",
    `mirror: ${statuses.join(", ")}`,
  );
  const s2 = await hedger.state("USDC/EURC");
  check(
    s2.net === 0n && s2.position === 0n,
    `hedger closed the hedge (position $${s2.position / 1_000_000n})`,
  );
  const run = await new Reconciler({
    chain: onchain,
    mirror: locks,
    venues,
    hedges: store,
    events,
    runs: new PrismaReconciliationStore(tx),
    actions,
    clock,
    pairs: ["USDC/EURC"],
  }).run();
  check(
    run.ok,
    `reconciliation: ${run.mismatches.length} mismatches across ${run.checked.locks} locks`,
  );
  for (const m of run.mismatches) console.log("   mismatch", JSON.stringify(m));
}

// Everything this script does on the chain is reverted at the end, so it can run again.
const snapshot = (await rpc("evm_snapshot", [])) as Hex;
try {
  await main();
} catch (err) {
  console.error(err);
  failures++;
} finally {
  await rpc("evm_revert", [snapshot]);
  console.log("local chain reverted to its state before the run");
}
console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
