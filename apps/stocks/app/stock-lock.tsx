"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  PRODUCT_NAMES,
  STOCKS,
  erc20Abi,
  faucetCall,
  findSettlementRound,
  formatUnits,
  lockCalls,
  navFeedAbi,
  parseShares,
  payoff,
  perShare,
  positions as readPositions,
  quoteFromJson,
  settleCalls,
  transferCall,
  type Direction,
  type Position,
  type Product,
  type StockQuoteJson,
} from "@certa/stock-locks";
import { Badge, Button, Input, cn } from "@certa/ui";
import { createPublicClient, getAddress, http, isAddress, type Hash, type Hex } from "viem";
import { explainError } from "../lib/errors";
import { toChain, txUrl, type StocksNetwork } from "../lib/network";
import { connectBaseAccount, connectInjected, sendCalls, type Connection } from "../lib/wallet";

interface QuoteResponse {
  quote: StockQuoteJson;
  signature: Hex;
  terms: {
    symbol: string;
    product: Product;
    direction: Direction;
    market: { session: string; label: string; spreadBps: number };
    navPerShare: string;
    navUpdatedAt: number;
    multiplier: string;
    forwardPerShare: string;
    lowerPerShare: string;
    upperPerShare: string;
    usdcNotional: string;
    depositBps: string;
    feeBps: string;
  };
}

interface MarketResponse {
  market: { session: string; label: string; spreadBps: number };
  mainnet: { navPerShare: string; multiplier: string; updatedAt: number } | null;
  onchain: { paused: boolean } | null;
}

interface TxEntry {
  label: string;
  hash: Hash;
}

const usd = (minor: bigint) => formatUnits(minor, 6, 2);
const px = (wad: string | bigint) => `$${formatUnits(BigInt(wad), 18, 2)}`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
/** Market times are shown in New York time, where the close a lock matures at is 16:00. */
const when = (s: number) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/New_York",
  }).format(new Date(s * 1000)) + " ET";
const ago = (s: number) => {
  const m = Math.max(0, Math.round((Date.now() / 1000 - s) / 60));
  return m < 60
    ? `${m} min ago`
    : m < 2880
      ? `${Math.round(m / 60)} h ago`
      : `${Math.round(m / 1440)} days ago`;
};
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const DIRECTION_COPY: Record<Product, Record<Direction, [string, string]>> = {
  forward: {
    long: ["Lock a buying price", "Gain if the stock ends above it, pay if below"],
    short: ["Lock a selling price", "Gain if the stock ends below it, pay if above"],
  },
  earnings: {
    long: ["Lock a buying price", "Through the earnings release"],
    short: ["Lock a selling price", "Through the earnings release"],
  },
  collar: {
    long: ["Cap what I pay", "Pay between a floor and a cap, no premium"],
    short: ["Floor what I get", "Receive between a floor and a cap, no premium"],
  },
};

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: ReadonlyArray<readonly [T, string, string?]>;
  onChange: (v: T) => void;
}) {
  return (
    <div className={cn("mt-2 grid gap-2", options.length === 3 ? "grid-cols-3" : "grid-cols-2")}>
      {options.map(([v, title, hint]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={cn(
            "rounded-lg border px-3 py-3 text-left transition-colors duration-150",
            value === v
              ? "border-white/50 bg-surface-3"
              : "border-line bg-paper hover:border-line-strong",
          )}
        >
          <span className="block text-[14px] font-medium text-ink">{title}</span>
          {hint ? <span className="block text-[12px] text-ink-muted">{hint}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function StockLock({ network, live }: { network: StocksNetwork; live: boolean }) {
  const d = network.deployment;
  const chain = useMemo(() => toChain(network), [network]);
  const reader = useMemo(
    () => createPublicClient({ chain, transport: http(network.rpcUrl, { timeout: 15_000 }) }),
    [chain, network.rpcUrl],
  );
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);

  const [conn, setConn] = useState<Connection | null>(null);
  const [notUs, setNotUs] = useState(false);
  const [usdcBalance, setUsdcBalance] = useState<bigint | null>(null);
  const [ethBalance, setEthBalance] = useState<bigint | null>(null);
  const [locks, setLocks] = useState<Position[]>([]);

  const [symbol, setSymbol] = useState<string>("AAPL");
  const [product, setProduct] = useState<Product>("forward");
  const [direction, setDirection] = useState<Direction>("long");
  const [shares, setShares] = useState("5");
  const [date, setDate] = useState(() => isoDay(Date.now() + 91 * 86_400_000));
  const [timing, setTiming] = useState<"after-close" | "before-open">("after-close");
  const [protection, setProtection] = useState(10);
  const [market, setMarket] = useState<MarketResponse | null>(null);
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [transferTo, setTransferTo] = useState<Record<string, string>>({});

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [txs, setTxs] = useState<TxEntry[]>([]);

  const baseAccountOk = network.chainId === 84532;

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let stop = false;
    fetch(`/api/market?symbol=${symbol}`)
      .then((r) => r.json() as Promise<MarketResponse>)
      .then((m) => {
        if (!stop) setMarket(m);
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [symbol]);

  const load = useCallback(async () => {
    if (!conn) return;
    try {
      const [bal, eth, mine] = await Promise.all([
        reader.readContract({
          address: d.usdc,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [conn.address],
        }),
        reader.getBalance({ address: conn.address }),
        readPositions(reader, d, conn.address),
      ]);
      setUsdcBalance(bal);
      setEthBalance(eth);
      setLocks(mine);
    } catch (err) {
      setError(explainError(err));
    }
  }, [conn, d, reader]);

  useEffect(() => {
    void load();
  }, [load]);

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

  async function send(label: string, calls: Parameters<typeof sendCalls>[2]) {
    if (!conn) throw new Error("Connect a wallet first.");
    const hashes = await sendCalls(conn, network, calls, reader, origin);
    setTxs((t) => [...hashes.map((hash) => ({ label, hash })), ...t].slice(0, 10));
  }

  const connect = (kind: "base" | "injected") =>
    run(kind === "base" ? "Signing in" : "Connecting", async () => {
      setConn(
        kind === "base"
          ? await connectBaseAccount(network, origin)
          : await connectInjected(network),
      );
    });

  const sharesUnits = parseShares(shares);
  const navPerShare =
    market?.mainnet && market.mainnet.navPerShare ? BigInt(market.mainnet.navPerShare) : null;
  const notional = sharesUnits && navPerShare ? (sharesUnits * navPerShare) / 10n ** 20n : null;
  const formError = !sharesUnits ? "Enter a number of shares, like 5 or 2.5." : null;
  const shownMarket = market && STOCKS.some((s) => s.symbol === symbol) ? market : null;

  const getQuote = () =>
    run("Getting a quote", async () => {
      if (!conn) throw new Error("Connect a wallet first.");
      setQuote(null);
      const res = await fetch("/api/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          notUsPerson: notUs,
          account: conn.address,
          symbol,
          product,
          direction,
          shares,
          date,
          timing,
          protection: product === "collar" ? protection / 100 : undefined,
        }),
      });
      const body = (await res.json()) as QuoteResponse | { error: string };
      if (!res.ok || "error" in body) throw new Error("error" in body ? body.error : "No quote.");
      setQuote(body);
    });

  const lock = () =>
    run("Locking", async () => {
      if (!quote) return;
      await send(
        `Lock ${quote.terms.symbol}`,
        lockCalls(d, quoteFromJson(quote.quote), quote.signature),
      );
      setQuote(null);
    });

  const faucet = () => run("Getting test USDC", () => send("Faucet tUSDC", [faucetCall(d)]));

  const timeTravel = (p: Position) =>
    run(`Time travel #${p.lockId}`, async () => {
      const res = await fetch("/api/time-travel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lockId: p.lockId.toString() }),
      });
      const body = (await res.json()) as { hash?: Hash | null; navTx?: Hash; error?: string };
      if (!res.ok) throw new Error(body.error ?? "Time travel failed.");
      const entries: TxEntry[] = [];
      if (body.hash) entries.push({ label: `Time travel #${p.lockId}`, hash: body.hash });
      if (body.navTx) entries.push({ label: `Publish ${p.symbol} NAV`, hash: body.navTx });
      setTxs((t) => [...entries, ...t].slice(0, 10));
    });

  const settle = (p: Position) =>
    run(`Settle #${p.lockId}`, async () => {
      const feed = p.symbol === "?" ? undefined : d.feeds[p.symbol];
      if (!feed) throw new Error("Unknown stock.");
      const round = await findSettlementRound(reader, feed, BigInt(p.maturity));
      if (round === null) {
        throw new Error(
          "No price has been published since maturity yet. Use Time travel, or wait for the market to open.",
        );
      }
      const r = await reader.readContract({
        address: feed,
        abi: navFeedAbi,
        functionName: "getRoundData",
        args: [round],
      });
      const pnl = payoff(p.direction, p.quantity, p.lowerStrike, p.upperStrike, r[1] * 10n ** 10n);
      const shortfall = pnl < 0n && -pnl > p.deposit ? -pnl - p.deposit : 0n;
      await send(`Settle #${p.lockId}`, settleCalls(d, p.lockId, round, shortfall));
    });

  const transfer = (p: Position) =>
    run(`Transfer #${p.lockId}`, async () => {
      if (!conn) return;
      const to = transferTo[p.lockId.toString()]?.trim() ?? "";
      if (!isAddress(to)) throw new Error("Enter the address to send the lock to.");
      await send(`Transfer #${p.lockId}`, [
        transferCall(d, conn.address, getAddress(to), p.lockId),
      ]);
    });

  const expiresIn = quote ? Number(quote.quote.expiry) - now : 0;
  const copy = DIRECTION_COPY[product];

  return (
    <div className="mt-10 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
      <section className="fyn-card fyn-enter-2 rounded-card p-6 sm:p-7">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-[17px] font-medium text-ink">New stock lock</h2>
          {!live ? <Badge tone="caution">Quotes offline</Badge> : null}
        </div>

        <fieldset className="mt-6">
          <legend className="eyebrow">Stock</legend>
          <div className="mt-2 grid grid-cols-4 gap-2 sm:grid-cols-7">
            {STOCKS.map((s) => (
              <button
                key={s.symbol}
                type="button"
                aria-pressed={s.symbol === symbol}
                onClick={() => {
                  setSymbol(s.symbol);
                  setMarket(null);
                  setQuote(null);
                }}
                className={cn(
                  "rounded-lg border px-2 py-2 text-left transition-colors duration-150",
                  s.symbol === symbol
                    ? "border-white/50 bg-surface-3"
                    : "border-line bg-paper hover:border-line-strong",
                )}
              >
                <span className="block text-[14px] font-medium text-ink">{s.symbol}</span>
                <span className="block truncate text-[11px] text-ink-muted">{s.name}</span>
              </button>
            ))}
          </div>
          <MarketLine market={shownMarket} symbol={symbol} />
        </fieldset>

        <fieldset className="mt-6">
          <legend className="eyebrow">Product</legend>
          <Segmented
            value={product}
            onChange={(v) => {
              setProduct(v);
              setQuote(null);
            }}
            options={[
              ["forward", "Forward", "One price, any date"],
              ["earnings", "Earnings lock", "Across a release"],
              ["collar", "Zero-cost collar", "A band, no premium"],
            ]}
          />
        </fieldset>

        <fieldset className="mt-6">
          <legend className="eyebrow">I want to</legend>
          <Segmented
            value={direction}
            onChange={(v) => {
              setDirection(v);
              setQuote(null);
            }}
            options={[
              ["long", copy.long[0], copy.long[1]],
              ["short", copy.short[0], copy.short[1]],
            ]}
          />
        </fieldset>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <Input
            label="Shares"
            inputMode="decimal"
            value={shares}
            suffix={symbol}
            hint={notional !== null ? `≈ ${usd(notional)} USDC at today's price` : undefined}
            onChange={(e) => {
              setShares(e.target.value);
              setQuote(null);
            }}
          />
          <Input
            label={
              product === "earnings" ? "Earnings release date" : "Maturity (16:00 New York close)"
            }
            type="date"
            value={date}
            min={isoDay(Date.now() + 2 * 86_400_000)}
            max={isoDay(Date.now() + 364 * 86_400_000)}
            onChange={(e) => {
              setDate(e.target.value);
              setQuote(null);
            }}
          />
        </div>

        {product === "earnings" ? (
          <fieldset className="mt-4">
            <legend className="eyebrow">Release</legend>
            <Segmented
              value={timing}
              onChange={(v) => {
                setTiming(v);
                setQuote(null);
              }}
              options={[
                ["after-close", "After the close", "Matures the next day's close"],
                ["before-open", "Before the open", "Matures that day's close"],
              ]}
            />
          </fieldset>
        ) : null}

        {product === "collar" ? (
          <label className="mt-5 block">
            <span className="eyebrow">
              {direction === "long" ? "Cap" : "Floor"} {protection}%{" "}
              {direction === "long" ? "above" : "below"} the forward
            </span>
            <input
              type="range"
              min={2}
              max={30}
              value={protection}
              onChange={(e) => {
                setProtection(Number(e.target.value));
                setQuote(null);
              }}
              className="mt-3 w-full accent-white"
            />
            <span className="block text-[12px] text-ink-dim">
              The other strike is solved so the collar costs nothing up front.
            </span>
          </label>
        ) : null}

        <label className="mt-6 flex items-start gap-3 text-[14px] text-ink-muted">
          <input
            type="checkbox"
            checked={notUs}
            onChange={(e) => setNotUs(e.target.checked)}
            className="mt-1 h-4 w-4 accent-white"
          />
          <span>
            I am not a US person, I am not in the United States, and I understand this is a testnet
            demo with test USDC.
          </span>
        </label>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {!conn ? (
            <>
              {baseAccountOk ? (
                <Button onClick={() => connect("base")} disabled={busy !== null}>
                  Sign in with Base Account{network.sponsored ? " · no gas" : ""}
                </Button>
              ) : null}
              <Button
                variant={baseAccountOk ? "secondary" : "primary"}
                onClick={() => connect("injected")}
                disabled={busy !== null}
              >
                Browser wallet
              </Button>
            </>
          ) : (
            <Button
              onClick={getQuote}
              disabled={!live || !notUs || formError !== null || busy !== null}
            >
              {busy === "Getting a quote" ? "Pricing…" : "Get quote"}
            </Button>
          )}
          {formError && conn ? <span className="text-[13px] text-caution">{formError}</span> : null}
        </div>

        {quote ? (
          <QuoteCard
            quote={quote}
            expiresIn={expiresIn}
            busy={busy}
            sponsored={conn?.kind === "base" && network.sponsored}
            onLock={lock}
          />
        ) : null}

        {error ? (
          <p
            role="alert"
            className="mt-5 rounded-lg border border-negative/40 bg-negative/10 px-4 py-3 text-[14px] text-ink"
          >
            {error}
          </p>
        ) : null}
      </section>

      <aside className="space-y-6">
        <section className="fyn-card fyn-enter-3 rounded-card p-6">
          <h2 className="text-[17px] font-medium text-ink">Wallet</h2>
          {conn ? (
            <div className="mt-4 space-y-3 text-[14px]">
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono-ui text-ink">{short(conn.address)}</span>
                <Badge tone={conn.kind === "base" ? "accent" : "neutral"}>
                  {conn.kind === "base"
                    ? `Base Account${network.sponsored ? " · sponsored" : ""}`
                    : "Browser wallet"}
                </Badge>
              </div>
              <div className="flex justify-between text-ink-muted">
                <span>Test USDC</span>
                <span className="tabular text-ink">
                  {usdcBalance === null ? "…" : usd(usdcBalance)}
                </span>
              </div>
              {conn.kind === "injected" ? (
                <div className="flex justify-between text-ink-muted">
                  <span>ETH for gas</span>
                  <span className="tabular text-ink">
                    {ethBalance === null ? "…" : formatUnits(ethBalance, 18, 5)}
                  </span>
                </div>
              ) : null}
              <Button variant="secondary" size="sm" onClick={faucet} disabled={busy !== null}>
                Get 10,000 test USDC
              </Button>
            </div>
          ) : (
            <p className="mt-3 text-[14px] text-ink-muted">
              Connect to see your balance and locks.
            </p>
          )}
        </section>

        <section className="fyn-card rounded-card p-6">
          <h2 className="text-[17px] font-medium text-ink">Your locks</h2>
          {locks.length === 0 ? (
            <p className="mt-3 text-[14px] text-ink-muted">
              None yet. Each lock is an NFT in your wallet.
            </p>
          ) : (
            <ul className="mt-4 space-y-4">
              {locks.map((p) => (
                <LockRow
                  key={p.lockId.toString()}
                  p={p}
                  now={now}
                  busy={busy}
                  sandbox={d.sandbox}
                  transferTo={transferTo[p.lockId.toString()] ?? ""}
                  onTransferTo={(v) => setTransferTo((t) => ({ ...t, [p.lockId.toString()]: v }))}
                  onTimeTravel={() => timeTravel(p)}
                  onSettle={() => settle(p)}
                  onTransfer={() => transfer(p)}
                />
              ))}
            </ul>
          )}
        </section>

        {txs.length ? (
          <section className="fyn-card rounded-card p-6">
            <h2 className="text-[17px] font-medium text-ink">Activity</h2>
            <ul className="mt-3 space-y-2 text-[13px]">
              {txs.map((t) => {
                const href = txUrl(network, t.hash);
                return (
                  <li key={`${t.label}-${t.hash}`} className="flex justify-between gap-3">
                    <span className="text-ink-muted">{t.label}</span>
                    {href ? (
                      <a
                        className="font-mono-ui text-ink hover:underline"
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {short(t.hash)}
                      </a>
                    ) : (
                      <span className="font-mono-ui text-ink">{short(t.hash)}</span>
                    )}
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

function MarketLine({ market, symbol }: { market: MarketResponse | null; symbol: string }) {
  if (!market) {
    return <p className="mt-2 text-[12px] text-ink-dim">Reading the {symbol} NAV feed…</p>;
  }
  const m = market.mainnet;
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-dim">
      {m ? (
        <span className="tabular text-ink">
          {symbol} {px(m.navPerShare)} a share
        </span>
      ) : (
        <span>No mainnet price right now.</span>
      )}
      {m ? <span>Chainlink B20 NAV on Base, updated {ago(m.updatedAt)}</span> : null}
      <Badge tone={market.market.session === "regular" ? "positive" : "caution"}>
        {market.market.label}
      </Badge>
      {market.onchain?.paused ? <Badge tone="negative">Paused: corporate action</Badge> : null}
    </p>
  );
}

function QuoteCard({
  quote,
  expiresIn,
  busy,
  sponsored,
  onLock,
}: {
  quote: QuoteResponse;
  expiresIn: number;
  busy: string | null;
  sponsored: boolean;
  onLock: () => void;
}) {
  const t = quote.terms;
  const q = quoteFromJson(quote.quote);
  const m = BigInt(t.multiplier);
  const banded = q.lowerStrike !== q.upperStrike;
  const nav = (BigInt(t.navPerShare) * m) / 10n ** 18n;
  const scenarios = [-10n, 0n, 10n].map((pct) => {
    const s = (nav * (100n + pct)) / 100n;
    return [pct, payoff(t.direction, q.quantity, q.lowerStrike, q.upperStrike, s)] as const;
  });
  const expired = expiresIn <= 0;
  const rows: Array<[string, string]> = [
    banded
      ? ["Band per share", `${px(t.lowerPerShare)} – ${px(t.upperPerShare)}`]
      : ["Locked price per share", px(t.lowerPerShare)],
    ["Today per share", `${px(t.navPerShare)} (forward ${px(t.forwardPerShare)})`],
    ["Notional", `${usd(BigInt(t.usdcNotional))} USDC`],
    ["Deposit (returned at settlement)", `${usd(q.deposit)} USDC · ${Number(t.depositBps) / 100}%`],
    ["Fee", `${usd(q.fee)} USDC · ${Number(t.feeBps) / 100}%`],
    ...(q.eventTime > 0n
      ? [["Earnings release", when(Number(q.eventTime))] as [string, string]]
      : []),
    ["Matures", when(Number(q.maturity))],
    [
      "Market",
      `${t.market.label}${t.market.spreadBps ? ` (${t.market.spreadBps} bps spread)` : ""}`,
    ],
  ];
  return (
    <div className="mt-6 rounded-card border border-line-strong bg-surface-2 p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[15px] font-medium text-ink">
          {PRODUCT_NAMES[t.product]} · {t.symbol}
        </h3>
        <Badge tone={expired ? "negative" : expiresIn < 30 ? "caution" : "neutral"}>
          {expired ? "Expired" : `Valid ${expiresIn}s`}
        </Badge>
      </div>
      <dl className="mt-4 space-y-2 text-[14px]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4">
            <dt className="text-ink-muted">{k}</dt>
            <dd className="tabular text-right text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 grid grid-cols-3 gap-2 text-center text-[12px]">
        {scenarios.map(([pct, pnl]) => (
          <div key={pct.toString()} className="rounded-lg border border-line px-2 py-2">
            <div className="text-ink-dim">
              Stock {pct === 0n ? "flat" : `${pct > 0n ? "+" : ""}${pct}%`}
            </div>
            <div
              className={cn(
                "tabular mt-1 text-[13px]",
                pnl > 0n ? "text-positive" : pnl < 0n ? "text-negative" : "text-ink",
              )}
            >
              {pnl > 0n ? "+" : ""}
              {usd(pnl)}
            </div>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[12px] text-ink-dim">
        Cash-settled in USDC at the first Chainlink NAV at or after maturity. A loss beyond the
        deposit is paid at settlement. The lock is an NFT: whoever holds it at maturity is paid.
      </p>
      <Button className="mt-4 w-full" onClick={onLock} disabled={expired || busy !== null}>
        {busy === "Locking" ? "Locking…" : `Lock it${sponsored ? " · gas sponsored" : ""}`}
      </Button>
    </div>
  );
}

function LockRow({
  p,
  now,
  busy,
  sandbox,
  transferTo,
  onTransferTo,
  onTimeTravel,
  onSettle,
  onTransfer,
}: {
  p: Position;
  now: number;
  busy: string | null;
  sandbox: boolean;
  transferTo: string;
  onTransferTo: (v: string) => void;
  onTimeTravel: () => void;
  onSettle: () => void;
  onTransfer: () => void;
}) {
  const matured = p.maturity <= now;
  const strike = (w: bigint) => px(perShare(w, p.multiplierAtLock));
  const band =
    p.lowerStrike === p.upperStrike
      ? strike(p.lowerStrike)
      : `${strike(p.lowerStrike)}–${strike(p.upperStrike)}`;
  return (
    <li className="rounded-lg border border-line p-4 text-[13px]">
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium text-ink">
          #{p.lockId.toString()} · {p.direction === "long" ? "Buy" : "Sell"} {p.symbol} at {band}
        </span>
        <Badge
          tone={p.status === "Active" ? "accent" : p.status === "Settled" ? "positive" : "negative"}
        >
          {p.status}
        </Badge>
      </div>
      <p className="mt-1 text-ink-muted">
        {PRODUCT_NAMES[p.product]} ·{" "}
        {formatUnits((p.quantity * p.multiplierAtLock) / 10n ** 18n, 8, 4)} shares · matures{" "}
        {when(p.maturity)}
      </p>
      {p.settlement ? (
        <p className="mt-1 text-ink-muted">
          Settled at {px(perShare(p.settlement.nav, p.settlement.multiplier))} a share:{" "}
          <span className={p.settlement.pnl >= 0n ? "text-positive" : "text-negative"}>
            {p.settlement.pnl >= 0n ? "+" : ""}
            {usd(p.settlement.pnl)} USDC
          </span>
        </p>
      ) : null}
      {p.status === "Active" ? (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            {sandbox && !matured ? (
              <Button size="sm" variant="secondary" onClick={onTimeTravel} disabled={busy !== null}>
                Time travel to maturity
              </Button>
            ) : null}
            <Button size="sm" onClick={onSettle} disabled={!matured || busy !== null}>
              Settle
            </Button>
          </div>
          <div className="mt-3 flex gap-2">
            <input
              value={transferTo}
              onChange={(e) => onTransferTo(e.target.value)}
              placeholder="0x… send this lock to"
              aria-label={`Send lock ${p.lockId.toString()} to`}
              className="min-w-0 flex-1 rounded-lg border border-line bg-paper px-3 py-1.5 font-mono-ui text-[12px] text-ink"
            />
            <Button size="sm" variant="ghost" onClick={onTransfer} disabled={busy !== null}>
              Transfer
            </Button>
          </div>
        </>
      ) : null}
    </li>
  );
}
