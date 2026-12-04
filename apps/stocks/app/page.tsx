import { headers } from "next/headers";
import { AppFooter, AppHeader, Badge } from "@certa/ui";
import { addressUrl, type StocksNetwork } from "../lib/network";
import { readLastPrices, type LastPrice } from "../lib/read-prices";
import { loadNetwork, operatorAccount, visitorCountry } from "../lib/server";
import { StockLock } from "./stock-lock";

export const dynamic = "force-dynamic";

export default async function Home() {
  const loaded = loadNetwork();
  const network = loaded.ok ? loaded.network : null;
  const country = visitorCountry(await headers());
  const prices: LastPrice[] = network ? await readLastPrices(network) : [];
  const live = Boolean(operatorAccount()) && Boolean(network);

  return (
    <>
      <AppHeader
        name="Certa"
        app="Stock Locks"
        actions={<Badge tone="caution">{network?.chainName ?? "Base Sepolia"} · testnet</Badge>}
      />
      <main className="fyn-wrap py-12 sm:py-16">
        <section className="fyn-enter-1 max-w-3xl">
          <span className="eyebrow">Programmable stock markets</span>
          <h1 className="fyn-h1 mt-5 text-ink">
            Lock today&apos;s price of a stock you will buy later.
          </h1>
          <p className="mt-5 max-w-2xl text-[16px] leading-relaxed text-ink-muted">
            Pick a tokenized stock and a date up to a year out. Put down a deposit of 10–30%, and
            the price is yours at maturity, whatever the market does. The pool is your counterparty;
            settlement is on-chain and never reads the market price again. Priced from Pyth&apos;s
            equity feeds.
          </p>
        </section>

        <NonUsNotice blocked={country === "US"} />

        {!network ? (
          <div className="fyn-card mt-10 rounded-card p-6 text-ink-muted">
            {loaded.ok ? null : loaded.reason} The page goes live as soon as they are.
          </div>
        ) : country === "US" ? null : (
          <StockLock network={network} lastPrices={prices} live={live} />
        )}

        <HowItWorks />
        {network ? <Contracts explorer={network.explorerUrl} contracts={network} /> : null}
      </main>
      <AppFooter
        name="Certa"
        note="Testnet demo for the Base Builder Quest. Test tokens only: no real stock, no shareholder rights, not investment advice."
      />
    </>
  );
}

function NonUsNotice({ blocked }: { blocked: boolean }) {
  return (
    <div
      role="note"
      className={`mt-8 max-w-3xl rounded-card border px-5 py-4 text-[14px] leading-relaxed ${
        blocked
          ? "border-negative/40 bg-negative/10 text-ink"
          : "border-caution/30 bg-caution/10 text-ink"
      }`}
    >
      <strong className="font-medium">Not available to US persons.</strong>{" "}
      {blocked
        ? "You appear to be in the United States, so quotes are switched off here."
        : "Stock Locks is not offered in the United States or to US persons. To get a quote you confirm you are neither."}{" "}
      This is a Base Sepolia testnet demo: every token is a worthless test token and the stock
      tokens (tAAPL, tTSLA, tNVDA) stand in for tokenized stocks, because none exist on Base
      Sepolia. They carry no shareholder rights.
    </div>
  );
}

function HowItWorks() {
  const steps = [
    [
      "Quote",
      "The server refreshes Pyth's price on-chain, prices the forward (spot plus cost of carry) and signs the quote.",
    ],
    [
      "Lock",
      "Your wallet sends the signed quote. The deposit goes to escrow, the fee to the pool, and pool capital is reserved.",
    ],
    [
      "Mature",
      "On the date, you pay the locked amount and receive exactly the locked shares (or the reverse when selling).",
    ],
    [
      "Settle",
      "Settlement pays from its float and returns your deposit. It never reads the oracle, so a stale or wild price cannot touch an existing lock.",
    ],
  ] as const;
  return (
    <section className="mt-20">
      <span className="eyebrow">How it works</span>
      <ol className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {steps.map(([title, body], i) => (
          <li key={title} className="fyn-card rounded-card p-5">
            <span className="font-mono-ui text-[12px] text-ink-dim">0{i + 1}</span>
            <h3 className="mt-2 text-[15px] font-medium text-ink">{title}</h3>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">{body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Contracts({
  explorer,
  contracts: n,
}: {
  explorer: string | null;
  contracts: StocksNetwork;
}) {
  const rows: Array<[string, string]> = [
    ["LockManager (sandbox, time travel)", n.contracts.lockManager],
    ["Settlement", n.contracts.settlement],
    ["OracleAdapter", n.contracts.oracle],
    ["CertaPool", n.contracts.pool],
    ["Pyth", n.contracts.pyth],
    ["Test USDC (tUSDC)", n.contracts.usdc],
    ...n.markets.map((m): [string, string] => [`${m.token} (test stand-in)`, m.tokenAddress]),
  ];
  return (
    <section className="mt-16">
      <span className="eyebrow">Contracts on {n.chainName}</span>
      <ul className="mt-5 divide-y divide-line rounded-card border border-line">
        {rows.map(([label, addr]) => {
          const href = explorer ? addressUrl({ explorerUrl: explorer }, addr) : null;
          return (
            <li
              key={label}
              className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-[14px]"
            >
              <span className="text-ink-muted">{label}</span>
              {href ? (
                <a href={href} className="font-mono-ui text-[13px] text-ink hover:underline">
                  {addr}
                </a>
              ) : (
                <span className="font-mono-ui text-[13px] text-ink">{addr}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
