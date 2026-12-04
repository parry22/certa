import { headers } from "next/headers";
import { AppFooter, AppHeader, Badge } from "@certa/ui";
import { STOCKS } from "@certa/stock-locks";
import { addressUrl, type StocksNetwork } from "../lib/network";
import { loadNetwork, operatorAccount, visitorCountry } from "../lib/server";
import { AGENT_QUOTE_PRICE } from "../lib/x402";
import { StockLock } from "./stock-lock";

export const dynamic = "force-dynamic";

export default async function Home() {
  const loaded = loadNetwork();
  const network = loaded.ok ? loaded.network : null;
  const country = visitorCountry(await headers());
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
          <h1 className="fyn-h1 mt-5 text-ink">Lock a stock&apos;s price for a date you choose.</h1>
          <p className="mt-5 max-w-2xl text-[16px] leading-relaxed text-ink-muted">
            Forwards, earnings locks and zero-cost collars on US stocks, cash-settled in USDC on
            Base. Prices come from Chainlink&apos;s Base Tokenized Equities (Coinbase B20) NAV
            feeds, and corporate actions are in the price. Every lock is an NFT: transfer it and the
            settlement goes with it.
          </p>
        </section>

        <NonUsNotice blocked={country === "US"} />

        {!network ? (
          <div className="fyn-card mt-10 rounded-card p-6 text-ink-muted">
            {loaded.ok ? null : loaded.reason} The page goes live as soon as they are.
          </div>
        ) : country === "US" ? null : (
          <StockLock network={network} live={live} />
        )}

        <Products />
        <HowItWorks />
        <Agents />
        {network ? <Contracts network={network} /> : null}
      </main>
      <AppFooter
        name="Certa"
        note="Testnet demo for the Base Builder Quest. Test USDC only: no real stock, no shareholder rights, not investment advice, not available to US persons."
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
      This is a Base Sepolia testnet demo settled in worthless test USDC. A lock is a cash-settled
      contract on a stock&apos;s price: it carries no shareholder rights and no claim on any share.
    </div>
  );
}

function Products() {
  const items = [
    [
      "Forward",
      "Lock one price for a date up to a year out: the NAV plus the cost of carry. Buy side gains if the stock ends higher, sell side if lower.",
    ],
    [
      "Earnings lock",
      "A forward (or band) across an earnings release, maturing at the first close after it. Priced for the release's typical move.",
    ],
    [
      "Zero-cost collar",
      "Lock a band instead of a point: choose your cap (or floor), and the other side is solved with Black's model so it costs nothing up front.",
    ],
  ] as const;
  return (
    <section className="mt-20">
      <span className="eyebrow">One primitive, three products</span>
      <ul className="mt-6 grid gap-4 md:grid-cols-3">
        {items.map(([title, body]) => (
          <li key={title} className="fyn-card rounded-card p-5">
            <h3 className="text-[15px] font-medium text-ink">{title}</h3>
            <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">{body}</p>
          </li>
        ))}
      </ul>
      <p className="mt-4 max-w-3xl text-[13px] text-ink-dim">
        Every product settles the same way: per token, long receives S − clamp(S, floor, cap) and
        short the opposite, where S is the settlement NAV. A forward is a band of width zero.
      </p>
    </section>
  );
}

function HowItWorks() {
  const steps = [
    [
      "Quote",
      "The server mirrors the stock's Base mainnet NAV feed and multiplier, prices the product for the market session (wider spreads after hours, paused during corporate actions) and signs it.",
    ],
    [
      "Lock",
      "One batched call: approve and createLock. The deposit goes to escrow, the fee to the pool, pool capital is reserved, and the lock NFT is minted to you.",
    ],
    [
      "Mature",
      "The lock settles at the first NAV the feed publishes at or after maturity, so no one picks the price by picking the time. Never against a paused oracle.",
    ],
    [
      "Settle",
      "The holder is paid any gain in USDC from the float, with the deposit back; a loss comes out of the deposit first. The demo's time travel brings maturity forward.",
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

function Agents() {
  return (
    <section className="mt-20 max-w-3xl">
      <span className="eyebrow">For agents</span>
      <p className="mt-4 text-[15px] leading-relaxed text-ink-muted">
        An MCP server exposes <code className="font-mono-ui text-ink">quote</code>,{" "}
        <code className="font-mono-ui text-ink">lock</code>,{" "}
        <code className="font-mono-ui text-ink">settle</code> and{" "}
        <code className="font-mono-ui text-ink">positions</code> over the Stock Locks SDK. Quotes
        for agents are pay-per-call with x402: {AGENT_QUOTE_PRICE} in USDC on Base Sepolia to{" "}
        <code className="font-mono-ui text-ink">POST /api/agent/quote</code>.
      </p>
      <pre className="mt-4 overflow-x-auto rounded-card border border-line bg-surface-2 p-4 text-[12px] text-ink">
        {`claude mcp add certa-stocks -- npx tsx apps/stocks/mcp/server.ts`}
      </pre>
    </section>
  );
}

function Contracts({ network: n }: { network: StocksNetwork }) {
  const d = n.deployment;
  const rows: Array<[string, string]> = [
    ["StockLockManager (ERC-721, sandbox time travel)", d.stockLockManager],
    ["B20NavOracle", d.oracle],
    ["B20 registry (stand-in)", d.registry],
    ["Test USDC (tUSDC)", d.usdc],
    ...STOCKS.flatMap((s): Array<[string, string]> => [
      ...(d.feeds[s.symbol]
        ? [[`Coinbase ${s.symbol} NAV feed (mirror)`, d.feeds[s.symbol]!] as [string, string]]
        : []),
    ]),
  ];
  return (
    <section className="mt-16">
      <span className="eyebrow">Contracts on {n.chainName}</span>
      <p className="mt-3 max-w-3xl text-[13px] text-ink-dim">
        Base Sepolia has no B20 tokens, registry or NAV feeds, so the demo deploys stand-ins with
        the mainnet interfaces and mirrors each Base mainnet feed&apos;s answer and update time into
        them. On Base mainnet the oracle reads the real feeds unchanged.
      </p>
      <ul className="mt-5 divide-y divide-line rounded-card border border-line">
        {rows.map(([label, addr]) => {
          const href = addressUrl(n, addr);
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
