"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  createPublicClient,
  createWalletClient,
  custom,
  getAddress,
  http,
  type Address,
  type EIP1193Provider,
  type Hash,
  type WalletClient,
} from "viem";
import { MoneyError, money, parseMoney } from "@certa/money";
import { Badge, Button, Input, Money } from "@certa/ui";
import { erc20Abi, poolAbi } from "../lib/abi";
import { explainError } from "../lib/errors";
import { addressUrl, toChain, txUrl, type PoolNetwork } from "../lib/network";
import {
  GAS_RESERVE_USDC_MINOR,
  SHARE_DECIMALS,
  assetsToShares,
  cancelReturnShares,
  claimPayout,
  claimState,
  claimableAtFor,
  depositableBalance,
  feesWithFloor,
  formatDuration,
  formatFixed,
  maxClaimableShares,
  sharesForWithdrawal,
  sharesToAssets,
  type PoolTotals,
} from "../lib/pool-math";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

/** How many of the newest withdrawal requests to scan for this wallet's (ids are global). */
const REQUEST_SCAN = 500n;

interface OpenRequest {
  id: bigint;
  shares: bigint;
  assetsAtRequest: bigint;
  claimableAt: bigint;
  /** What claiming every share pays now: the lower of its value now and at request. */
  payout: bigint;
}

interface AccountState {
  usdc: bigint;
  shares: bigint;
  allowance: bigint;
  totals: PoolTotals;
  /** USDC that may leave now: min(claimableUnderCap, liquidFreeAssets). */
  available: bigint;
  notice: bigint;
  requests: OpenRequest[];
}

interface TxEntry {
  label: string;
  hash: Hash;
  status: "pending" | "confirmed" | "failed";
}

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000));
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const dateTime = (seconds: bigint) =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(Number(seconds) * 1000),
  );
const usdc = (minor: bigint) => money(minor, "USDC");

function parseAmount(input: string): { minor: bigint } | { error: string } {
  if (!input.trim()) return { error: "Enter an amount." };
  try {
    const m = parseMoney(input, "USDC");
    if (m.minor <= 0n) return { error: "Enter an amount above zero." };
    return { minor: m.minor };
  } catch (err) {
    return {
      error:
        err instanceof MoneyError && /precision/.test(err.message)
          ? "USDC has at most 6 decimals."
          : "Enter an amount like 100 or 2,500.50.",
    };
  }
}

export function PoolWallet({ network, pool }: { network: PoolNetwork; pool: Address }) {
  const chain = useMemo(() => toChain(network), [network]);
  const reader = useMemo(
    () => createPublicClient({ chain, transport: http(network.rpcUrl, { timeout: 10_000 }) }),
    [chain, network.rpcUrl],
  );

  const [hasWallet, setHasWallet] = useState<boolean | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [state, setState] = useState<AccountState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [txs, setTxs] = useState<TxEntry[]>([]);
  const [now, setNow] = useState<bigint>(nowSeconds);

  const wallet = useCallback((): WalletClient => {
    if (!window.ethereum) throw new Error("No browser wallet found.");
    return createWalletClient({ chain, transport: custom(window.ethereum) });
  }, [chain]);

  // Find the wallet and restore a connection the site already has, without a prompt.
  useEffect(() => {
    const eth = window.ethereum;
    setHasWallet(Boolean(eth));
    if (!eth) return;
    const onAccounts = (accounts: unknown) => {
      const list = Array.isArray(accounts) ? (accounts as string[]) : [];
      setAccount(list[0] ? getAddress(list[0]) : null);
    };
    const onChain = (id: unknown) =>
      setChainId(typeof id === "string" ? Number.parseInt(id, 16) : null);
    eth.request({ method: "eth_accounts" }).then(onAccounts, () => undefined);
    eth.request({ method: "eth_chainId" }).then(onChain, () => undefined);
    eth.on("accountsChanged", onAccounts);
    eth.on("chainChanged", onChain);
    return () => {
      eth.removeListener("accountsChanged", onAccounts);
      eth.removeListener("chainChanged", onChain);
    };
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(nowSeconds()), 30_000);
    return () => clearInterval(t);
  }, []);

  const load = useCallback(async () => {
    if (!account) return;
    try {
      const p = { address: pool, abi: poolAbi } as const;
      // Every read at one block, so payouts are computed from totals that match the requests.
      const blockNumber = await reader.getBlockNumber();
      const [usdcBal, shares, allowance, totalAssets, totalSupply, capped, liquid, notice, next] =
        await reader.multicall({
          blockNumber,
          allowFailure: false,
          contracts: [
            { address: network.usdc, abi: erc20Abi, functionName: "balanceOf", args: [account] },
            { ...p, functionName: "balanceOf", args: [account] },
            {
              address: network.usdc,
              abi: erc20Abi,
              functionName: "allowance",
              args: [account, pool],
            },
            { ...p, functionName: "totalAssets" },
            { ...p, functionName: "totalSupply" },
            { ...p, functionName: "claimableUnderCap" },
            { ...p, functionName: "liquidFreeAssets" },
            { ...p, functionName: "withdrawalNotice" },
            { ...p, functionName: "nextRequestId" },
          ],
        });

      // Request ids are global; scan the newest ones for this wallet's open requests.
      const ids: bigint[] = [];
      for (let id = next - 1n; id >= 1n && id >= next - REQUEST_SCAN; id--) ids.push(id);
      const rows = ids.length
        ? await reader.multicall({
            blockNumber,
            allowFailure: false,
            contracts: ids.map((id) => ({
              ...p,
              functionName: "requests" as const,
              args: [id] as const,
            })),
          })
        : [];
      const mine = rows
        .map((r, i) => ({ id: ids[i]!, r }))
        .filter(({ r }) => r[5] && r[0].toLowerCase() === account.toLowerCase());
      const totals = { totalAssets, totalSupply };

      setState({
        usdc: usdcBal,
        shares,
        allowance,
        totals,
        available: capped < liquid ? capped : liquid,
        notice: BigInt(notice),
        requests: mine
          .map(({ id, r }) => ({
            id,
            shares: r[2],
            assetsAtRequest: r[3],
            claimableAt: BigInt(r[4]),
            // Exactly what claim() pays for every share, at the block read above.
            payout: claimPayout(r[2], { shares: r[2], assetsAtRequest: r[3] }, totals),
          }))
          .sort((a, b) => (a.claimableAt < b.claimableAt ? -1 : 1)),
      });
      setLoadError(null);
      setNow(nowSeconds());
    } catch (err) {
      setLoadError(
        `Could not read your position from the chain. ${explainError(err, network.chainName)}`,
      );
    }
  }, [account, network.usdc, pool, reader]);

  useEffect(() => {
    if (account) void load();
    else setState(null);
  }, [account, load]);

  async function connect() {
    setError(null);
    try {
      const [addr] = await wallet().requestAddresses();
      setAccount(addr ?? null);
      setChainId(await wallet().getChainId());
    } catch (err) {
      setError(explainError(err, network.chainName));
    }
  }

  async function ensureChain() {
    const w = wallet();
    const current = await w.getChainId();
    if (current === network.chainId) return;
    try {
      await w.switchChain({ id: network.chainId });
    } catch (err) {
      const unknownChain = (e: unknown): boolean =>
        typeof e === "object" &&
        e !== null &&
        ((e as { code?: unknown }).code === 4902 || unknownChain((e as { cause?: unknown }).cause));
      if (!unknownChain(err)) throw err;
      await w.addChain({ chain });
      await w.switchChain({ id: network.chainId });
    }
    setChainId(network.chainId);
  }

  async function switchNetwork() {
    setError(null);
    try {
      await ensureChain();
    } catch (err) {
      setError(explainError(err, network.chainName));
    }
  }

  /** Arc drops transactions under its fee floor, so never send below it. */
  async function fees() {
    const floor = BigInt(network.minMaxFeePerGasWei);
    try {
      return feesWithFloor(await reader.estimateFeesPerGas(), floor);
    } catch {
      return { maxFeePerGas: floor, maxPriorityFeePerGas: 1_000_000_000n };
    }
  }

  /** Record a sent transaction, wait for it, and fail loudly if it reverted. */
  async function track(label: string, sent: Promise<Hash>) {
    const hash = await sent;
    setTxs((t) => [{ label, hash, status: "pending" }, ...t]);
    const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 120_000 });
    const status = receipt.status === "success" ? "confirmed" : "failed";
    setTxs((t) => t.map((x) => (x.hash === hash ? { ...x, status } : x)));
    if (status === "failed") throw new Error(`${label} was reverted on-chain. Nothing changed.`);
  }

  async function run(step: string, fn: (from: Address) => Promise<void>) {
    if (!account) return;
    setError(null);
    setBusy(step);
    try {
      await ensureChain();
      await fn(account);
    } catch (err) {
      setError(explainError(err, network.chainName));
    } finally {
      setBusy(null);
      void load();
    }
  }

  // ------------------------------------------------------------------ deposit

  const [depositInput, setDepositInput] = useState("");
  const [depositError, setDepositError] = useState<string | null>(null);

  async function onDeposit(e: FormEvent) {
    e.preventDefault();
    const parsed = parseAmount(depositInput);
    if ("error" in parsed) return setDepositError(parsed.error);
    if (state && parsed.minor > state.usdc) {
      return setDepositError("That is more USDC than this wallet holds.");
    }
    if (state && parsed.minor > depositableBalance(state.usdc)) {
      // Arc takes gas in USDC from this same balance: approve and deposit would fail.
      return setDepositError(
        `Keep ${formatFixed(GAS_RESERVE_USDC_MINOR, 6, 6, 2)} USDC for gas: Arc charges gas in USDC.`,
      );
    }
    setDepositError(null);
    const amount = parsed.minor;
    await run("deposit", async (from) => {
      const w = wallet();
      const allowance = await reader.readContract({
        address: network.usdc,
        abi: erc20Abi,
        functionName: "allowance",
        args: [from, pool],
      });
      if (allowance < amount) {
        setBusy("approve");
        const call = {
          address: network.usdc,
          abi: erc20Abi,
          functionName: "approve",
          args: [pool, amount], // exactly this deposit, never unlimited
        } as const;
        // Simulate first: a revert comes back decoded, before the wallet asks to sign.
        await reader.simulateContract({ account: from, ...call });
        await track(
          "Approve USDC",
          w.writeContract({ account: from, chain, ...call, ...(await fees()) }),
        );
      }
      setBusy("deposit");
      const call = {
        address: pool,
        abi: poolAbi,
        functionName: "deposit",
        args: [amount, from],
      } as const;
      // Simulate first: a revert comes back decoded, before the wallet asks to sign.
      await reader.simulateContract({ account: from, ...call });
      await track("Deposit", w.writeContract({ account: from, chain, ...call, ...(await fees()) }));
      setDepositInput("");
    });
  }

  // ------------------------------------------------------------------ withdraw

  const [withdrawInput, setWithdrawInput] = useState("");
  const [withdrawAll, setWithdrawAll] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  async function onRequest(e: FormEvent) {
    e.preventDefault();
    if (!state) return;
    let shares: bigint;
    if (withdrawAll) {
      shares = state.shares;
    } else {
      const parsed = parseAmount(withdrawInput);
      if ("error" in parsed) return setWithdrawError(parsed.error);
      if (parsed.minor > sharesToAssets(state.shares, state.totals)) {
        return setWithdrawError("That is more than your shares are worth. Use All.");
      }
      shares = sharesForWithdrawal(parsed.minor, state.shares, state.totals);
    }
    if (shares <= 0n) return setWithdrawError("You hold no pool shares.");
    setWithdrawError(null);
    await run("request", async (from) => {
      const call = {
        address: pool,
        abi: poolAbi,
        functionName: "requestRedeem",
        args: [shares, from],
      } as const;
      // Simulate first: a revert comes back decoded, before the wallet asks to sign.
      await reader.simulateContract({ account: from, ...call });
      await track(
        "Request withdrawal",
        wallet().writeContract({ account: from, chain, ...call, ...(await fees()) }),
      );
      setWithdrawInput("");
      setWithdrawAll(false);
    });
  }

  async function claim(r: OpenRequest, shares: bigint) {
    await run(`claim-${r.id}`, async (from) => {
      const call = {
        address: pool,
        abi: poolAbi,
        functionName: "claim",
        args: [r.id, shares],
      } as const;
      // Simulate first: a revert comes back decoded, before the wallet asks to sign.
      await reader.simulateContract({ account: from, ...call });
      await track(
        `Claim request #${r.id}`,
        wallet().writeContract({ account: from, chain, ...call, ...(await fees()) }),
      );
    });
  }

  async function cancel(r: OpenRequest) {
    await run(`cancel-${r.id}`, async (from) => {
      const call = {
        address: pool,
        abi: poolAbi,
        functionName: "cancelWithdrawal",
        args: [r.id],
      } as const;
      // Simulate first: a revert comes back decoded, before the wallet asks to sign.
      await reader.simulateContract({ account: from, ...call });
      await track(
        `Cancel request #${r.id}`,
        wallet().writeContract({ account: from, chain, ...call, ...(await fees()) }),
      );
    });
  }

  // ------------------------------------------------------------------ render

  if (hasWallet === null) {
    return <Panel title="Your position">Looking for a browser wallet…</Panel>;
  }
  if (!hasWallet) {
    return (
      <Panel title="Your position">
        <p>
          No browser wallet found. Install one that supports custom networks (for example MetaMask
          or Rabby), then reload this page to deposit testnet USDC.
        </p>
      </Panel>
    );
  }
  if (!account) {
    return (
      <Panel title="Your position">
        <p>Connect a wallet to see your balance and shares, deposit, or withdraw.</p>
        <div className="mt-5">
          <Button onClick={connect}>Connect wallet</Button>
        </div>
        <ErrorLine message={error} />
      </Panel>
    );
  }

  const wrongChain = chainId !== null && chainId !== network.chainId;
  const value = state ? sharesToAssets(state.shares, state.totals) : null;
  const depositPreview = (() => {
    const parsed = depositInput ? parseAmount(depositInput) : null;
    return state && parsed && "minor" in parsed ? assetsToShares(parsed.minor, state.totals) : null;
  })();
  const accountLink = addressUrl(network, account);

  return (
    <div className="flex flex-col gap-4">
      <Panel
        title="Your position"
        aside={
          accountLink ? (
            <a
              href={accountLink}
              target="_blank"
              rel="noreferrer"
              className="font-mono-ui text-[12px] text-ink-muted hover:text-ink"
            >
              {short(account)} ↗
            </a>
          ) : (
            <span className="font-mono-ui text-[12px] text-ink-muted">{short(account)}</span>
          )
        }
      >
        {wrongChain ? (
          <div className="mb-5 flex flex-col gap-3 rounded-lg border border-caution/30 bg-caution/10 p-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[14px] text-ink">Your wallet is on another network.</p>
            <Button size="sm" onClick={switchNetwork}>
              Switch to {network.chainName}
            </Button>
          </div>
        ) : null}
        {loadError ? <p className="text-sm text-negative">{loadError}</p> : null}
        <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-3">
          <Figure label="USDC in wallet">{state ? <Money value={usdc(state.usdc)} /> : "…"}</Figure>
          <Figure label="Pool shares">
            {state ? (
              <span className="tabular">{formatFixed(state.shares, SHARE_DECIMALS, 6)} cpUSDC</span>
            ) : (
              "…"
            )}
          </Figure>
          <Figure label="Their value now">
            {value !== null ? <Money value={usdc(value)} /> : "…"}
          </Figure>
        </dl>
        <ErrorLine message={error} />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Deposit">
          <form onSubmit={onDeposit} className="flex flex-col gap-4" noValidate>
            <Input
              label="Amount"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              suffix="USDC"
              value={depositInput}
              onChange={(e) => setDepositInput(e.target.value)}
              {...(depositError ? { error: depositError } : {})}
              hint={
                depositPreview !== null ? (
                  <>
                    About {formatFixed(depositPreview, SHARE_DECIMALS, 6)} shares at today&apos;s
                    price.
                  </>
                ) : (
                  "Two signatures: approve this exact amount, then deposit."
                )
              }
            />
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={busy !== null || wrongChain}>
                {busy === "approve"
                  ? "Approving…"
                  : busy === "deposit"
                    ? "Depositing…"
                    : "Approve and deposit"}
              </Button>
              {state && depositableBalance(state.usdc) > 0n ? (
                <Button
                  variant="ghost"
                  size="md"
                  onClick={() =>
                    setDepositInput(
                      formatFixed(depositableBalance(state.usdc), 6, 6).replaceAll(",", ""),
                    )
                  }
                >
                  Max
                </Button>
              ) : null}
            </div>
          </form>
        </Panel>

        <Panel title="Withdraw">
          <form onSubmit={onRequest} className="flex flex-col gap-4" noValidate>
            <Input
              label="Amount"
              inputMode="decimal"
              autoComplete="off"
              placeholder={withdrawAll ? "All shares" : "0.00"}
              suffix="USDC"
              disabled={withdrawAll}
              value={withdrawAll ? "" : withdrawInput}
              onChange={(e) => setWithdrawInput(e.target.value)}
              {...(withdrawError ? { error: withdrawError } : {})}
              hint={
                state ? (
                  <>
                    {formatDuration(state.notice)} notice: claimable from{" "}
                    {dateTime(claimableAtFor(now, state.notice))}. Queued shares take losses but
                    earn nothing.
                  </>
                ) : undefined
              }
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                disabled={busy !== null || wrongChain || !state || state.shares === 0n}
              >
                {busy === "request" ? "Requesting…" : "Request withdrawal"}
              </Button>
              <label className="flex items-center gap-2 text-[14px] text-ink-muted">
                <input
                  type="checkbox"
                  checked={withdrawAll}
                  onChange={(e) => setWithdrawAll(e.target.checked)}
                  className="h-4 w-4 accent-white"
                />
                All shares
              </label>
            </div>
          </form>
        </Panel>
      </div>

      <Panel title="Withdrawal requests">
        {!state ? (
          <p>Loading…</p>
        ) : state.requests.length === 0 ? (
          <p>No open requests from this wallet.</p>
        ) : (
          <ul className="flex flex-col border-t border-line">
            {state.requests.map((r) => {
              const when = claimState(r.claimableAt, now);
              const partShares = maxClaimableShares(r.shares, r.payout, state.available);
              const full = partShares === r.shares;
              const partPay = full ? r.payout : claimPayout(partShares, r, state.totals);
              const cancelBack = cancelReturnShares(r, state.totals);
              return (
                <li
                  key={r.id.toString()}
                  className="flex flex-col gap-3 border-b border-line py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono-ui text-[12px] text-ink-dim">
                        #{r.id.toString()}
                      </span>
                      <Money value={usdc(r.payout)} className="text-[15px] text-ink" />
                      {when.ready ? (
                        <Badge tone="positive">Ready</Badge>
                      ) : (
                        <Badge tone="caution">In {formatDuration(when.secondsLeft)}</Badge>
                      )}
                    </div>
                    <p className="mt-1 text-[13px] text-ink-muted">
                      {formatFixed(r.shares, SHARE_DECIMALS, 6)} shares · claimable from{" "}
                      {dateTime(r.claimableAt)}
                    </p>
                    {cancelBack < r.shares ? (
                      <p className="mt-1 text-[13px] text-ink-muted">
                        The pool&apos;s share price rose while this request queued: cancelling
                        returns {formatFixed(cancelBack, SHARE_DECIMALS, 6)} shares, worth what the
                        request was worth, and the rest go to the depositors who stayed.
                      </p>
                    ) : null}
                    {when.ready && !full ? (
                      <p className="mt-1 text-[13px] text-caution">
                        {partShares > 0n ? (
                          <>
                            Only <Money value={usdc(partPay)} /> can leave now without passing the
                            utilisation cap.
                          </>
                        ) : (
                          "No USDC can leave right now: the rest backs open locks. Try again after locks settle."
                        )}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={!when.ready || busy !== null || wrongChain || partShares === 0n}
                      onClick={() => claim(r, partShares)}
                    >
                      {busy === `claim-${r.id}` ? "Claiming…" : full ? "Claim" : "Claim part"}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy !== null || wrongChain}
                      onClick={() => cancel(r)}
                    >
                      {busy === `cancel-${r.id}` ? "Cancelling…" : "Cancel"}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {txs.length > 0 ? (
        <Panel title="Transactions">
          <ul className="flex flex-col gap-2">
            {txs.map((t) => {
              const link = txUrl(network, t.hash);
              return (
                <li
                  key={t.hash}
                  className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="text-[14px] text-ink">
                    {t.label}{" "}
                    <Badge
                      tone={
                        t.status === "confirmed"
                          ? "positive"
                          : t.status === "failed"
                            ? "negative"
                            : "neutral"
                      }
                    >
                      {t.status === "pending"
                        ? "Pending"
                        : t.status === "confirmed"
                          ? "Confirmed"
                          : "Reverted"}
                    </Badge>
                  </span>
                  {link ? (
                    <a
                      href={link}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono-ui break-all text-[12px] text-ink-muted hover:text-ink"
                    >
                      {short(t.hash)} ↗
                    </a>
                  ) : (
                    <span className="font-mono-ui break-all text-[12px] text-ink-muted">
                      {t.hash}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

function Panel({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="fyn-card rounded-card p-5 sm:p-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="eyebrow">{title}</h3>
        {aside}
      </div>
      <div className="text-[14px] leading-relaxed text-ink-muted">{children}</div>
    </section>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-3 sm:block sm:border-0 sm:py-0">
      <dt className="text-[13px] text-ink-muted">{label}</dt>
      <dd className="text-[17px] text-ink sm:mt-1">{children}</dd>
    </div>
  );
}

function ErrorLine({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="mt-4 text-sm text-negative">
      {message}
    </p>
  ) : null;
}
