"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createPublicClient,
  createWalletClient,
  custom,
  getAddress,
  http,
  numberToHex,
  type Address,
  type EIP1193Provider,
  type Hash,
  type Hex,
} from "viem";
import { Badge, Button, Input, cn } from "@certa/ui";
import { LOCK_STATUS, lockManagerAbi, settlementAbi, tokenAbi } from "../lib/abi";
import { explainError } from "../lib/errors";
import { toChain, txUrl, type StocksNetwork } from "../lib/network";
import { LIMITS, daysUntil, formatUnits, type Side } from "../lib/pricing";
import type { LastPrice } from "../lib/read-prices";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

/** How many of the newest lock ids to scan for this wallet's locks (ids are global). */
const LOCK_SCAN = 300n;

interface QuoteResponse {
  quote: {
    customer: Address;
    receiver: Address;
    pairId: Hex;
    side: number;
    deliverAmount: string;
    receiveAmount: string;
    rate: string;
    fee: string;
    partnerMarkup: string;
    deposit: string;
    maturity: string;
    expiry: string;
    nonce: string;
    partnerId: Hex;
  };
  signature: Hex;
  display: {
    symbol: string;
    token: string;
    side: Side;
    spotPrice: string;
    forwardPrice: string;
    carryBps: string;
    shares: string;
    depositBps: string;
    feeBps: string;
    pythTx: Hex | null;
  };
}

interface MyLock {
  id: bigint;
  symbol: string;
  token: string;
  side: Side;
  status: (typeof LOCK_STATUS)[number];
  maturity: bigint;
  deliverToken: Address;
  deliverAmount: bigint;
  receiveAmount: bigint;
  usdcNotional: bigint;
  deposit: bigint;
  rate: bigint;
}

interface TxEntry {
  label: string;
  hash: Hash;
  status: "pending" | "confirmed" | "failed";
}

const usd = (minor: bigint) => formatUnits(minor, 6, 2);
const shares = (minor: bigint) => formatUnits(minor, 6, 4);
const price18 = (wad: string | bigint) => formatUnits(BigInt(wad), 18, 2);
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const dateOf = (s: bigint) =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(Number(s) * 1000),
  );
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function StockLock({
  network,
  lastPrices,
  live,
}: {
  network: StocksNetwork;
  lastPrices: LastPrice[];
  live: boolean;
}) {
  const chain = useMemo(() => toChain(network), [network]);
  const reader = useMemo(
    () => createPublicClient({ chain, transport: http(network.rpcUrl, { timeout: 15_000 }) }),
    [chain, network.rpcUrl],
  );

  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [notUs, setNotUs] = useState(false);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [ethBalance, setEthBalance] = useState<bigint | null>(null);
  const [locks, setLocks] = useState<MyLock[]>([]);

  const [symbol, setSymbol] = useState(network.markets[0]?.symbol ?? "AAPL");
  const [side, setSide] = useState<Side>("buy");
  const [amount, setAmount] = useState("1000");
  const [date, setDate] = useState(() => isoDay(Date.now() + 90 * 86_400_000));
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [txs, setTxs] = useState<TxEntry[]>([]);

  const market = network.markets.find((m) => m.symbol === symbol) ?? network.markets[0]!;
  const tokenOf = useCallback(
    (addr: Address) =>
      addr.toLowerCase() === network.contracts.usdc.toLowerCase()
        ? "tUSDC"
        : (network.markets.find((m) => m.tokenAddress.toLowerCase() === addr.toLowerCase())
            ?.token ?? short(addr)),
    [network],
  );

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  // Find the wallet and restore a connection the site already has, without a prompt.
  useEffect(() => {
    const eth = window.ethereum;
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

  const load = useCallback(async () => {
    if (!account) return;
    try {
      const tokens = [network.contracts.usdc, ...network.markets.map((m) => m.tokenAddress)];
      const [bals, next, eth] = await Promise.all([
        reader.multicall({
          allowFailure: false,
          contracts: tokens.map((t) => ({
            address: t,
            abi: tokenAbi,
            functionName: "balanceOf" as const,
            args: [account] as const,
          })),
        }),
        reader.readContract({
          address: network.contracts.lockManager,
          abi: lockManagerAbi,
          functionName: "nextLockId",
        }),
        reader.getBalance({ address: account }),
      ]);
      setBalances(Object.fromEntries(tokens.map((t, i) => [tokenOf(t), bals[i]!])));
      setEthBalance(eth);

      const ids: bigint[] = [];
      for (let id = next - 1n; id >= 1n && id >= next - LOCK_SCAN; id--) ids.push(id);
      const rows = ids.length
        ? await reader.multicall({
            allowFailure: false,
            contracts: ids.map((id) => ({
              address: network.contracts.lockManager,
              abi: lockManagerAbi,
              functionName: "getLock" as const,
              args: [id] as const,
            })),
          })
        : [];
      setLocks(
        rows
          .map((l, i) => ({ l, id: ids[i]! }))
          .filter(({ l }) => l.customer.toLowerCase() === account.toLowerCase())
          .map(({ l, id }) => {
            const m = network.markets.find((x) => x.pairId === l.pairId);
            return {
              id,
              symbol: m?.symbol ?? "?",
              token: m?.token ?? "?",
              side: l.side === 0 ? ("buy" as const) : ("sell" as const),
              status: LOCK_STATUS[l.status] ?? "None",
              maturity: l.maturity,
              deliverToken: l.deliverToken,
              deliverAmount: l.deliverAmount,
              receiveAmount: l.receiveAmount,
              usdcNotional: l.usdcNotional,
              deposit: l.deposit,
              rate: l.rate,
            };
          }),
      );
    } catch (err) {
      setError(explainError(err));
    }
  }, [account, network, reader, tokenOf]);

  useEffect(() => {
    void load();
  }, [load]);

  const wallet = useCallback(() => {
    if (!window.ethereum) throw new Error("No browser wallet found.");
    return createWalletClient({ chain, transport: custom(window.ethereum) });
  }, [chain]);

  async function connect() {
    setError(null);
    if (!window.ethereum) {
      setError("No browser wallet found. Install Coinbase Wallet, MetaMask or Rabby and reload.");
      return;
    }
    try {
      const [a] = await wallet().requestAddresses();
      if (a) setAccount(getAddress(a));
      await ensureChain();
    } catch (err) {
      setError(explainError(err));
    }
  }

  async function ensureChain() {
    const eth = window.ethereum;
    if (!eth) throw new Error("No browser wallet found.");
    const current = Number.parseInt((await eth.request({ method: "eth_chainId" })) as string, 16);
    if (current === network.chainId) return;
    try {
      await eth.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: numberToHex(network.chainId) }],
      });
    } catch {
      await eth.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: numberToHex(network.chainId),
            chainName: network.chainName,
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: [network.rpcUrl],
            ...(network.explorerUrl ? { blockExplorerUrls: [network.explorerUrl] } : {}),
          },
        ],
      });
    }
    setChainId(network.chainId);
  }

  /** Simulate, send and wait for one transaction, recording it in the activity list. */
  async function send(
    label: string,
    request: Parameters<ReturnType<typeof wallet>["writeContract"]>[0],
  ) {
    if (!account) throw new Error("Connect a wallet first.");
    await ensureChain();
    const { request: simulated } = await reader.simulateContract({
      ...(request as Parameters<typeof reader.simulateContract>[0]),
      account,
    });
    const hash = await wallet().writeContract({ ...simulated, account, chain } as Parameters<
      ReturnType<typeof wallet>["writeContract"]
    >[0]);
    setTxs((t) => [{ label, hash, status: "pending" as const }, ...t].slice(0, 8));
    const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 60_000 });
    const ok = receipt.status === "success";
    setTxs((t) =>
      t.map((x) =>
        x.hash === hash ? { ...x, status: ok ? ("confirmed" as const) : ("failed" as const) } : x,
      ),
    );
    if (!ok) throw new Error(`${label} failed on-chain.`);
    return receipt;
  }

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(explainError(err));
    } finally {
      setBusy(null);
      void load();
    }
  }

  const faucet = (token: Address, name: string) =>
    run(`Get ${name}`, async () => {
      await send(`Faucet ${name}`, {
        address: token,
        abi: tokenAbi,
        functionName: "faucet",
      } as never);
    });

  const days = daysUntil(date, Date.now());
  const amountMinor = /^\d+(\.\d{0,6})?$/.test(amount.trim())
    ? BigInt(Math.round(Number(amount.trim()) * 1e6))
    : null;
  const formError =
    amountMinor === null
      ? "Enter an amount like 1000 or 250.50."
      : amountMinor < LIMITS.minNotional || amountMinor > LIMITS.maxNotional
        ? "Lock between 10 and 10,000 USDC."
        : !(days >= LIMITS.minDays && days <= LIMITS.maxDays)
          ? "Pick a date between tomorrow and a year from today."
          : null;

  const getQuote = () =>
    run("Getting a quote", async () => {
      if (!account) throw new Error("Connect a wallet first.");
      setQuote(null);
      const res = await fetch("/api/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          notUsPerson: notUs,
          account,
          symbol,
          side,
          usdcNotional: String(amountMinor),
          days,
        }),
      });
      const body = (await res.json()) as QuoteResponse | { error: string };
      if (!res.ok || "error" in body) throw new Error("error" in body ? body.error : "No quote.");
      setQuote(body);
    });

  const lock = () =>
    run("Locking", async () => {
      if (!quote || !account) return;
      const q = quote.quote;
      const upfront = BigInt(q.deposit) + BigInt(q.fee);
      const allowance = await reader.readContract({
        address: network.contracts.usdc,
        abi: tokenAbi,
        functionName: "allowance",
        args: [account, network.contracts.lockManager],
      });
      if (allowance < upfront) {
        await send("Approve deposit + fee", {
          address: network.contracts.usdc,
          abi: tokenAbi,
          functionName: "approve",
          args: [network.contracts.lockManager, upfront],
        } as never);
      }
      await send(`Lock ${quote.display.symbol}`, {
        address: network.contracts.lockManager,
        abi: lockManagerAbi,
        functionName: "createLock",
        args: [
          {
            ...q,
            deliverAmount: BigInt(q.deliverAmount),
            receiveAmount: BigInt(q.receiveAmount),
            rate: BigInt(q.rate),
            fee: BigInt(q.fee),
            partnerMarkup: BigInt(q.partnerMarkup),
            deposit: BigInt(q.deposit),
            maturity: BigInt(q.maturity),
            expiry: BigInt(q.expiry),
            nonce: BigInt(q.nonce),
          },
          quote.signature,
        ],
      } as never);
      setQuote(null);
    });

  const timeTravel = (id: bigint) =>
    run(`Time travel #${id}`, async () => {
      const res = await fetch("/api/time-travel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lockId: id.toString() }),
      });
      const body = (await res.json()) as { hash?: Hash; error?: string };
      if (!res.ok) throw new Error(body.error ?? "Time travel failed.");
      if (body.hash)
        setTxs((t) =>
          [
            { label: `Time travel #${id}`, hash: body.hash!, status: "confirmed" as const },
            ...t,
          ].slice(0, 8),
        );
    });

  const settle = (l: MyLock) =>
    run(`Settle #${l.id}`, async () => {
      if (!account) return;
      const allowance = await reader.readContract({
        address: l.deliverToken,
        abi: tokenAbi,
        functionName: "allowance",
        args: [account, network.contracts.settlement],
      });
      if (allowance < l.deliverAmount) {
        await send(`Approve ${tokenOf(l.deliverToken)} for settlement`, {
          address: l.deliverToken,
          abi: tokenAbi,
          functionName: "approve",
          args: [network.contracts.settlement, l.deliverAmount],
        } as never);
      }
      await send(`Settle #${l.id}`, {
        address: network.contracts.settlement,
        abi: settlementAbi,
        functionName: "settle",
        args: [l.id],
      } as never);
    });

  const wrongChain = account !== null && chainId !== null && chainId !== network.chainId;
  const expiresIn = quote ? Number(quote.quote.expiry) - now : 0;

  return (
    <div className="mt-10 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
      {/* ---------------------------------------------------------------- lock form */}
      <section className="fyn-card fyn-enter-2 rounded-card p-6 sm:p-7">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-[17px] font-medium text-ink">New stock lock</h2>
          {!live ? <Badge tone="caution">Quotes offline</Badge> : null}
        </div>

        <fieldset className="mt-6">
          <legend className="eyebrow">Stock</legend>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {network.markets.map((m) => {
              const p = lastPrices.find((x) => x.symbol === m.symbol);
              const selected = m.symbol === symbol;
              return (
                <button
                  key={m.symbol}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setSymbol(m.symbol);
                    setQuote(null);
                  }}
                  className={cn(
                    "rounded-lg border px-3 py-3 text-left transition-colors duration-150",
                    selected
                      ? "border-white/50 bg-surface-3"
                      : "border-line bg-paper hover:border-line-strong",
                  )}
                >
                  <span className="block text-[15px] font-medium text-ink">{m.symbol}</span>
                  <span className="block text-[12px] text-ink-muted">{m.name}</span>
                  <span className="tabular mt-1 block text-[12px] text-ink-dim">
                    {p?.priceE8 ? `$${formatUnits(BigInt(p.priceE8), 8, 2)}` : "no price yet"}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[12px] text-ink-dim">
            Last Pyth price on-chain. A quote refreshes it from Pyth first.
          </p>
        </fieldset>

        <fieldset className="mt-6">
          <legend className="eyebrow">I will</legend>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {(
              [
                ["buy", `Buy ${market.symbol} later`, "Pay USDC at maturity, receive shares"],
                ["sell", `Sell ${market.symbol} later`, "Deliver shares at maturity, receive USDC"],
              ] as const
            ).map(([value, title, hint]) => (
              <button
                key={value}
                type="button"
                aria-pressed={side === value}
                onClick={() => {
                  setSide(value);
                  setQuote(null);
                }}
                className={cn(
                  "rounded-lg border px-3 py-3 text-left transition-colors duration-150",
                  side === value
                    ? "border-white/50 bg-surface-3"
                    : "border-line bg-paper hover:border-line-strong",
                )}
              >
                <span className="block text-[14px] font-medium text-ink">{title}</span>
                <span className="block text-[12px] text-ink-muted">{hint}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <Input
            label={side === "buy" ? "USDC to pay at maturity" : "USDC to receive at maturity"}
            inputMode="decimal"
            value={amount}
            suffix="tUSDC"
            onChange={(e) => {
              setAmount(e.target.value);
              setQuote(null);
            }}
          />
          <Input
            label="Maturity date"
            type="date"
            value={date}
            min={isoDay(Date.now() + 86_400_000)}
            max={isoDay(Date.now() + 365 * 86_400_000)}
            hint={
              Number.isFinite(days) && days > 0 ? `${days} day${days === 1 ? "" : "s"}` : undefined
            }
            onChange={(e) => {
              setDate(e.target.value);
              setQuote(null);
            }}
          />
        </div>

        <label className="mt-6 flex items-start gap-3 text-[14px] text-ink-muted">
          <input
            type="checkbox"
            checked={notUs}
            onChange={(e) => setNotUs(e.target.checked)}
            className="mt-1 h-4 w-4 accent-white"
          />
          <span>
            I am not a US person, I am not in the United States, and I understand these are test
            tokens with no value.
          </span>
        </label>

        {formError ? <p className="mt-4 text-[13px] text-caution">{formError}</p> : null}

        <div className="mt-6 flex flex-wrap gap-3">
          {!account ? (
            <Button onClick={connect}>Connect wallet</Button>
          ) : wrongChain ? (
            <Button onClick={() => run("Switching network", ensureChain)}>
              Switch to {network.chainName}
            </Button>
          ) : (
            <Button
              onClick={getQuote}
              disabled={!notUs || formError !== null || busy !== null || !live}
            >
              {busy === "Getting a quote" ? "Refreshing Pyth and pricing…" : "Get quote"}
            </Button>
          )}
        </div>

        {quote ? (
          <QuoteCard
            quote={quote}
            expiresIn={expiresIn}
            busy={busy}
            onLock={lock}
            onRequote={getQuote}
            explorer={network.explorerUrl}
          />
        ) : null}

        {error ? (
          <p
            role="alert"
            className="mt-5 rounded-lg border border-negative/30 bg-negative/10 px-4 py-3 text-[14px] text-ink"
          >
            {error}
          </p>
        ) : null}
      </section>

      {/* ---------------------------------------------------------------- wallet + locks */}
      <aside className="flex flex-col gap-6">
        <section className="fyn-card fyn-enter-3 rounded-card p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[15px] font-medium text-ink">Wallet</h2>
            {account ? (
              <span className="font-mono-ui text-[12px] text-ink-muted">{short(account)}</span>
            ) : null}
          </div>
          {!account ? (
            <p className="mt-3 text-[14px] text-ink-muted">
              Connect a wallet on Base Sepolia. You need a little Base Sepolia ETH for gas; the test
              tokens come from the buttons below.
            </p>
          ) : (
            <>
              <ul className="mt-4 divide-y divide-line text-[14px]">
                <li className="flex justify-between py-2">
                  <span className="text-ink-muted">ETH (gas)</span>
                  <span className="tabular">
                    {ethBalance === null ? "…" : formatUnits(ethBalance, 18, 5)}
                  </span>
                </li>
                {[
                  { token: "tUSDC", address: network.contracts.usdc },
                  ...network.markets.map((m) => ({ token: m.token, address: m.tokenAddress })),
                ].map((t) => (
                  <li key={t.token} className="flex items-center justify-between gap-3 py-2">
                    <span className="text-ink-muted">{t.token}</span>
                    <span className="flex items-center gap-3">
                      <span className="tabular">
                        {balances[t.token] === undefined
                          ? "…"
                          : t.token === "tUSDC"
                            ? usd(balances[t.token]!)
                            : shares(balances[t.token]!)}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy !== null}
                        onClick={() => faucet(t.address, t.token)}
                      >
                        Get
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
              {ethBalance === 0n ? (
                <p className="mt-3 text-[13px] text-caution">
                  This wallet has no Base Sepolia ETH for gas. Get some from a Base Sepolia faucet
                  first.
                </p>
              ) : null}
            </>
          )}
        </section>

        <section className="fyn-card rounded-card p-6">
          <h2 className="text-[15px] font-medium text-ink">Your locks</h2>
          {locks.length === 0 ? (
            <p className="mt-3 text-[14px] text-ink-muted">No locks yet.</p>
          ) : (
            <ul className="mt-4 flex flex-col gap-3">
              {locks.map((l) => (
                <LockRow
                  key={l.id.toString()}
                  lock={l}
                  now={now}
                  busy={busy}
                  onTimeTravel={() => timeTravel(l.id)}
                  onSettle={() => settle(l)}
                  live={live}
                />
              ))}
            </ul>
          )}
        </section>

        {txs.length ? (
          <section className="fyn-card rounded-card p-6">
            <h2 className="text-[15px] font-medium text-ink">Activity</h2>
            <ul className="mt-3 flex flex-col gap-2 text-[13px]">
              {txs.map((t) => {
                const href = txUrl(network, t.hash);
                return (
                  <li key={t.hash} className="flex items-center justify-between gap-3">
                    <span className="text-ink-muted">{t.label}</span>
                    <span className="flex items-center gap-2">
                      <Badge
                        tone={
                          t.status === "confirmed"
                            ? "positive"
                            : t.status === "failed"
                              ? "negative"
                              : "neutral"
                        }
                      >
                        {t.status}
                      </Badge>
                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono-ui text-ink hover:underline"
                        >
                          {short(t.hash)}
                        </a>
                      ) : (
                        <span className="font-mono-ui">{short(t.hash)}</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </aside>
    </div>
  );
}

function QuoteCard({
  quote,
  expiresIn,
  busy,
  onLock,
  onRequote,
  explorer,
}: {
  quote: QuoteResponse;
  expiresIn: number;
  busy: string | null;
  onLock: () => void;
  onRequote: () => void;
  explorer: string | null;
}) {
  const d = quote.display;
  const q = quote.quote;
  const buy = d.side === "buy";
  const expired = expiresIn <= 0;
  const rows: Array<[string, string]> = [
    ["Pyth spot now", `$${price18(d.spotPrice)} per share`],
    [
      "Locked price",
      `$${price18(d.forwardPrice)} per share (spot + ${(Number(d.carryBps) / 100).toFixed(2)}% carry)`,
    ],
    [
      buy ? "You pay at maturity" : "You deliver at maturity",
      buy
        ? `${usd(BigInt(q.deliverAmount))} tUSDC`
        : `${shares(BigInt(q.deliverAmount))} ${d.token}`,
    ],
    [
      buy ? "You receive" : "You receive",
      buy
        ? `${shares(BigInt(q.receiveAmount))} ${d.token}`
        : `${usd(BigInt(q.receiveAmount))} tUSDC`,
    ],
    [
      "Deposit now (returned at settlement)",
      `${usd(BigInt(q.deposit))} tUSDC · ${(Number(d.depositBps) / 100).toFixed(0)}%`,
    ],
    ["Fee now", `${usd(BigInt(q.fee))} tUSDC · ${(Number(d.feeBps) / 100).toFixed(2)}%`],
    ["Maturity", dateOf(BigInt(q.maturity))],
  ];
  const pythHref = d.pythTx && explorer ? `${explorer}/tx/${d.pythTx}` : null;
  return (
    <div className="mt-6 rounded-lg border border-line-strong bg-paper p-5">
      <div className="flex items-center justify-between gap-3">
        <span className="eyebrow">Signed quote · {d.symbol}</span>
        <Badge tone={expired ? "negative" : expiresIn < 30 ? "caution" : "positive"}>
          {expired ? "expired" : `valid ${expiresIn}s`}
        </Badge>
      </div>
      <dl className="mt-4 divide-y divide-line text-[14px]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex flex-wrap justify-between gap-2 py-2">
            <dt className="text-ink-muted">{k}</dt>
            <dd className="tabular text-right text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      {pythHref ? (
        <p className="mt-2 text-[12px] text-ink-dim">
          Pyth price posted on-chain for this quote:{" "}
          <a href={pythHref} target="_blank" rel="noreferrer" className="underline">
            transaction
          </a>
        </p>
      ) : null}
      <div className="mt-5 flex gap-3">
        {expired ? (
          <Button onClick={onRequote} disabled={busy !== null}>
            New quote
          </Button>
        ) : (
          <Button onClick={onLock} disabled={busy !== null}>
            {busy === "Locking" ? "Locking…" : `Lock ${d.symbol} at $${price18(d.forwardPrice)}`}
          </Button>
        )}
      </div>
    </div>
  );
}

function LockRow({
  lock: l,
  now,
  busy,
  onTimeTravel,
  onSettle,
  live,
}: {
  lock: MyLock;
  now: number;
  busy: string | null;
  onTimeTravel: () => void;
  onSettle: () => void;
  live: boolean;
}) {
  const matured = BigInt(now) >= l.maturity;
  const shareAmt = l.side === "buy" ? l.receiveAmount : l.deliverAmount;
  const lockedPrice = shareAmt > 0n ? (l.usdcNotional * 10n ** 18n) / shareAmt : 0n;
  return (
    <li className="rounded-lg border border-line bg-paper p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[14px] font-medium text-ink">
          #{l.id.toString()} · {l.side === "buy" ? "Buy" : "Sell"} {l.symbol}
        </span>
        <Badge
          tone={l.status === "Settled" ? "positive" : l.status === "Active" ? "accent" : "neutral"}
        >
          {l.status}
        </Badge>
      </div>
      <p className="tabular mt-2 text-[13px] text-ink-muted">
        {shares(shareAmt)} {l.token} for {usd(l.usdcNotional)} tUSDC · $
        {formatUnits(lockedPrice, 18, 2)} per share
      </p>
      <p className="mt-1 text-[13px] text-ink-dim">
        {l.status === "Active" ? (matured ? "Matured " : "Matures ") : "Maturity "}
        {dateOf(l.maturity)} · deposit {usd(l.deposit)}
      </p>
      {l.status === "Active" ? (
        <div className="mt-3 flex gap-2">
          {!matured ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy !== null || !live}
              onClick={onTimeTravel}
            >
              Time travel to maturity
            </Button>
          ) : (
            <Button size="sm" disabled={busy !== null} onClick={onSettle}>
              Settle:{" "}
              {l.side === "buy"
                ? `pay ${usd(l.deliverAmount)} tUSDC`
                : `deliver ${shares(l.deliverAmount)} ${l.token}`}
            </Button>
          )}
        </div>
      ) : null}
    </li>
  );
}
