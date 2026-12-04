/**
 * Metric 4, pool deposit and withdrawal: the 7-day notice is enforced and share values are
 * exactly CertaPool's ERC-4626 arithmetic.
 *
 * Part 1, on an anvil fork of Arc testnet (arc-anvil, so Arc's native-USDC rules apply; nothing
 * is sent to a public network): a test account deposits into the sandbox CertaPool, the pool
 * earns (USDC paid straight in, as fees are), the account requests a withdrawal, the claim is
 * refused before 7 days (NoticeNotElapsed) and one minute before, allowed after, and pays the
 * lower of the value at request and now. Every share and asset figure is checked against the
 * ERC-4626 formulas with the virtual offset (lib/math.ts) to the minor unit.
 *
 * Part 2, read-only on the real sandbox pool: the notice is 7 days, and the conversions at one
 * block match the formulas.
 *
 *   pnpm --filter @certa/metrics pool
 *
 * METRICS_ANVIL_BIN (default arc-anvil), METRICS_FORK_PORT (8555), CERTA_RPC_URL (the fork's
 * source and part 2's chain; default Arc testnet's public RPC).
 */
import { spawn, type ChildProcess } from "node:child_process";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseEther,
  type Address,
  type PublicClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ERC20_ABI, POOL_ABI, arc, eventsIn, moved } from "./lib/chain.js";
import { int, opt, runId } from "./lib/env.js";
import { claimPayout, toAssets, toShares, units } from "./lib/math.js";
import { Recorder } from "./lib/report.js";
import { guard, log as logger } from "./lib/run.js";

const log = logger("pool");
const chain = arc();
const RUN = runId();
const fork = new Recorder(
  "pool-withdrawal",
  "Pool deposit and withdrawal",
  RUN,
  "claim refused before the 7-day notice and allowed after; shares and payouts match ERC-4626 exactly",
  (h) => `(anvil fork) ${h}`,
);
const live = new Recorder(
  "pool-live",
  "Sandbox pool (read-only)",
  RUN,
  "7-day notice on the deployed pool; conversions match ERC-4626 at one block",
  chain.tx,
);

const DAY = 86_400n;

async function startFork(port: number): Promise<ChildProcess> {
  const bin = opt("METRICS_ANVIL_BIN", "arc-anvil");
  const args = [
    ...(bin.includes("arc-anvil") ? ["--network", "arc"] : []),
    "--fork-url",
    chain.config.chain.rpcUrl,
    "--port",
    String(port),
    "--silent",
  ];
  log(`starting ${bin}, a fork of Arc testnet on port ${port}`);
  const child = spawn(bin, args, { stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (r.ok) return child;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error(`${bin} did not start on port ${port}`);
}

/** The revert's error name, or null when the call would succeed. */
async function refusal(f: () => Promise<unknown>): Promise<string | null> {
  try {
    await f();
    return null;
  } catch (e) {
    const r =
      e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    if (r instanceof ContractFunctionRevertedError)
      return r.data?.errorName ?? r.reason ?? "reverted";
    return e instanceof Error ? e.message.split("\n")[0]! : String(e);
  }
}

async function poolState(client: PublicClient, pool: Address, blockNumber?: bigint) {
  const read = <T>(functionName: "totalAssets" | "totalSupply" | "reservedAssets") =>
    client.readContract({ address: pool, abi: POOL_ABI, functionName, blockNumber }) as Promise<T>;
  const [totalAssets, totalSupply, reserved] = await Promise.all([
    read<bigint>("totalAssets"),
    read<bigint>("totalSupply"),
    read<bigint>("reservedAssets"),
  ]);
  return { totalAssets, totalSupply, reserved };
}

await guard([fork, live], async (saved) => {
  const pool = chain.addr.pool;

  // ---- Part 2 first (read-only, needs no fork)
  {
    const b = await chain.client.getBlockNumber();
    const s = await poolState(chain.client, pool, b);
    const notice = await chain.client.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "withdrawalNotice",
      blockNumber: b,
    });
    live.check(notice === 7n * DAY, `withdrawalNotice is ${notice} s, not 7 days`);
    for (const assets of [1n, 1_000_000n, 123_456_789n]) {
      const got = await chain.client.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "convertToShares",
        args: [assets],
        blockNumber: b,
      });
      const want = toShares(assets, s.totalAssets, s.totalSupply);
      live.check(got === want, `convertToShares(${assets}) = ${got}, formula ${want}`);
      const back = await chain.client.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "convertToAssets",
        args: [got],
        blockNumber: b,
      });
      live.check(
        back === toAssets(got, s.totalAssets, s.totalSupply),
        `convertToAssets(${got}) = ${back}, formula ${toAssets(got, s.totalAssets, s.totalSupply)}`,
      );
    }
    const util = await chain.client.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "utilisationBps",
      blockNumber: b,
    });
    const wantUtil = s.totalAssets === 0n ? 0n : (s.reserved * 10_000n) / s.totalAssets;
    live.check(util === wantUtil, `utilisationBps ${util}, formula ${wantUtil}`);
    Object.assign(live.figures, {
      pool,
      block: b.toString(),
      "withdrawal notice (days)": Number(notice) / 86_400,
      "total assets (USDC)": units(s.totalAssets),
      "total shares": s.totalSupply.toString(),
      "reserved (USDC)": units(s.reserved),
      "utilisation (bps)": util.toString(),
      "value of 1 USDC of shares (USDC)": units(
        toAssets(toShares(1_000_000n, s.totalAssets, s.totalSupply), s.totalAssets, s.totalSupply),
      ),
    });
    live.save(`notice ${Number(notice) / 86_400} days; conversions match at block ${b}`);
    saved.add(live.id);
  }

  // ---- Part 1 on a fork
  const port = int("METRICS_FORK_PORT", 8555);
  const anvil = await startFork(port);
  try {
    const url = `http://127.0.0.1:${port}`;
    const client = createPublicClient({ transport: http(url) }) as PublicClient;
    // A fresh key for each run, used only on the fork. Not anvil's well-known accounts: Arc
    // testnet's USDC blocks those, and the fork keeps the block list.
    const account = privateKeyToAccount(generatePrivateKey());
    const me = account.address;
    const forkChain = defineChain({
      id: await client.getChainId(),
      name: "Arc fork",
      nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
      rpcUrls: { default: { http: [url] } },
    });
    const wallet = createWalletClient({ account, chain: forkChain, transport: http(url) });
    const rpc = (method: string, params: unknown[]) =>
      client.request({ method: method as never, params: params as never });
    // Arc's USDC is the native token: 100 of it natively is 100 USDC through the ERC-20.
    await rpc("anvil_setBalance", [me, `0x${parseEther("100").toString(16)}`]);
    const usdc = chain.addr.usdc;
    const send = async (
      to: Address,
      abi: typeof POOL_ABI | typeof ERC20_ABI,
      fn: string,
      args: unknown[],
    ) => {
      const hash = await wallet.writeContract({
        address: to,
        abi,
        functionName: fn,
        args,
      } as never);
      const r = await client.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error(`${fn} reverted`);
      fork.tx(fn, hash);
      return r;
    };
    const shares = () =>
      client.readContract({ address: pool, abi: POOL_ABI, functionName: "balanceOf", args: [me] });

    // Deposit 10 USDC: minted shares = floor(assets * (supply + 1e6) / (assets_total + 1)).
    const deposit = 10_000_000n;
    let s = await poolState(client, pool);
    const wantShares = toShares(deposit, s.totalAssets, s.totalSupply);
    await send(usdc, ERC20_ABI, "approve", [pool, deposit]);
    const shares0 = await shares();
    await send(pool, POOL_ABI, "deposit", [deposit, me]);
    const minted = (await shares()) - shares0;
    fork.check(minted === wantShares, `deposit minted ${minted} shares, formula ${wantShares}`);

    // The pool earns 0.5 USDC (paid straight in, as fees and seized deposits are).
    await send(usdc, ERC20_ABI, "transfer", [pool, 500_000n]);
    s = await poolState(client, pool);
    const valueNow = await client.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "convertToAssets",
      args: [minted],
    });
    fork.check(
      valueNow === toAssets(minted, s.totalAssets, s.totalSupply),
      `convertToAssets after the gain ${valueNow}, formula ${toAssets(minted, s.totalAssets, s.totalSupply)}`,
    );
    fork.check(
      valueNow > deposit - 1n,
      `the shares are worth ${valueNow} after a gain, below the deposit`,
    );

    // Request the withdrawal of every share: assetsAtRequest = previewRedeem at request.
    const atRequest = toAssets(minted, s.totalAssets, s.totalSupply);
    const id = await client.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "nextRequestId",
    });
    const req = await send(pool, POOL_ABI, "requestRedeem", [minted, me]);
    const reqBlock = await client.getBlock({ blockNumber: req.blockNumber });
    const [, , rShares, rAssets, claimableAt, open] = await client.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "requests",
      args: [id],
    });
    fork.check(open && rShares === minted, "the request does not hold the shares");
    fork.check(rAssets === atRequest, `assetsAtRequest ${rAssets}, formula ${atRequest}`);
    fork.check(
      BigInt(claimableAt) === reqBlock.timestamp + 7n * DAY,
      `claimableAt ${claimableAt}, request time + 7 days ${reqBlock.timestamp + 7n * DAY}`,
    );

    const tryClaim = () =>
      client.simulateContract({
        account,
        address: pool,
        abi: POOL_ABI,
        functionName: "claim",
        args: [id, minted],
      });
    const now = await refusal(tryClaim);
    fork.check(
      now === "NoticeNotElapsed",
      `a claim at once was ${now ?? "allowed"}, not NoticeNotElapsed`,
    );

    // More gain while queued: queued shares earn nothing, so the claim pays the value at request.
    await send(usdc, ERC20_ABI, "transfer", [pool, 300_000n]);

    const head = await client.getBlock();
    const toJustBefore = BigInt(claimableAt) - head.timestamp - 60n;
    await rpc("evm_increaseTime", [Number(toJustBefore)]);
    await rpc("evm_mine", []);
    const early = await refusal(tryClaim);
    fork.check(
      early === "NoticeNotElapsed",
      `a claim one minute before the notice ends was ${early ?? "allowed"}`,
    );
    await rpc("evm_increaseTime", [61]);
    await rpc("evm_mine", []);
    const after = await refusal(tryClaim);
    fork.check(after === null, `a claim after 7 days was refused: ${after}`);

    s = await poolState(client, pool);
    const preview = await client.readContract({
      address: pool,
      abi: POOL_ABI,
      functionName: "previewRedeem",
      args: [minted],
    });
    fork.check(
      preview === toAssets(minted, s.totalAssets, s.totalSupply),
      `previewRedeem ${preview}, formula ${toAssets(minted, s.totalAssets, s.totalSupply)}`,
    );
    const wantPaid = claimPayout(minted, rShares, rAssets, preview);
    // What the claim paid, from its own logs: the account's balance also pays the claim's gas
    // (USDC is Arc's gas token), so a balance difference would understate it.
    let paid = 0n;
    if (after === null) {
      const r = await send(pool, POOL_ABI, "claim", [id, minted]);
      paid = moved(r, usdc, pool, me);
      const ev = eventsIn(r, POOL_ABI, pool).find((e) => e.eventName === "WithdrawalClaimed");
      fork.check(
        ev?.args.assets === paid && ev?.args.shares === minted,
        `WithdrawalClaimed says ${String(ev?.args.assets)} for ${String(ev?.args.shares)} shares`,
      );
    }
    fork.check(
      paid === wantPaid,
      `the claim paid ${paid}, min(value now, value at request) is ${wantPaid}`,
    );
    fork.check(
      paid === rAssets,
      `with a gain while queued the claim pays the value at request (${rAssets})`,
    );

    Object.assign(fork.figures, {
      "fork of": chain.config.chain.rpcUrl,
      pool,
      "deposit (USDC)": units(deposit),
      "shares minted": minted.toString(),
      "value at request (USDC)": units(rAssets),
      "value at claim (USDC)": units(preview),
      "paid (USDC)": units(paid),
      "claim at once": now ?? "allowed",
      "claim 1 minute before 7 days": early ?? "allowed",
      "claim after 7 days": after ?? "allowed",
    });
    fork.save(
      `notice enforced (refused at 0 s and 7 d − 60 s, allowed at 7 d); ${minted} shares, paid ${units(paid)} USDC, all exact`,
    );
    saved.add(fork.id);
  } finally {
    anvil.kill();
  }
});
process.exit();
