import { productName } from "@certa/config";
import { AppFooter, AppHeader, Badge } from "@certa/ui";

// Figures are the approved defaults in @certa/config (risk limits) and decisions.md.
const LIMITS = [
  { label: "Largest single lock", value: "$50,000" },
  { label: "Most per customer", value: "$250,000" },
  { label: "Net exposure per pair", value: "$1,000,000" },
  { label: "Pool capital reserved per lock", value: "10% of notional" },
];

const SOURCES = [
  {
    title: "Lock fees",
    body: "Each lock pays a 0.30% fee in USDC when it is created; the pool's share goes to depositors.",
  },
  {
    title: "Hedged, not directional",
    body: "The hedging engine offsets the pool's net EUR/USD exposure, so returns come from fees, not from a view on the rate.",
  },
  {
    title: "Collateral held per lock",
    body: "Each customer's deposit sits in an on-chain escrow for that lock. No role can withdraw it.",
  },
];

export default function Home() {
  const name = productName();
  const webUrl = process.env.NEXT_PUBLIC_CERTA_WEB_URL ?? "http://localhost:3000";
  return (
    <>
      <AppHeader
        name={name}
        app="Pool"
        homeHref={webUrl}
        actions={
          <a href={`${webUrl}/demo`} className="fyn-pill-light h-9 px-4 text-[13px]">
            <span>Join the waitlist</span>
            <span className="fyn-chevron" aria-hidden="true">
              ›
            </span>
          </a>
        }
      />
      <main className="fyn-wrap py-16 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
          <section className="fyn-enter-1 lg:col-span-6">
            <div className="flex items-center gap-3">
              <span className="eyebrow">Liquidity pool</span>
              <Badge>Waitlist</Badge>
            </div>
            <h1 className="fyn-h1 mt-5 text-ink">
              Returns from FX locks,
              <span className="block text-ink-muted">not crypto prices.</span>
            </h1>
            <p className="mt-6 max-w-lg text-[15px] leading-relaxed text-ink-muted">
              USDC in the pool backs the payouts of rate locks. Live pool figures appear here once
              the pool runs on mainnet; until then, join the waitlist.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href={`${webUrl}/demo`} className="fyn-pill-light">
                <span>Join the waitlist</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </a>
              <a href={`${webUrl}/legal#risk`} className="fyn-pill-dark">
                Read the risks
              </a>
            </div>
          </section>

          <section className="fyn-enter-2 fyn-card rounded-card p-6 sm:p-7 lg:col-span-6">
            <div className="flex items-center justify-between">
              <span className="eyebrow">Risk limits</span>
              <Badge tone="accent">Testnet</Badge>
            </div>
            <dl className="mt-5 border-t border-line">
              {LIMITS.map((l) => (
                <div
                  key={l.label}
                  className="flex items-baseline justify-between gap-4 border-b border-line py-3.5 last:border-0"
                >
                  <dt className="text-[14px] text-ink-muted">{l.label}</dt>
                  <dd className="tabular text-[15px] text-ink">{l.value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 text-[12px] leading-relaxed text-ink-dim">
              Enforced on-chain by RiskManager and LockManager. A breach pauses new locks; existing
              locks always settle.
            </p>
          </section>
        </div>

        <section className="mt-20 border-t border-line pt-12 sm:mt-28">
          <span className="eyebrow">How returns are made</span>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {SOURCES.map((s) => (
              <div key={s.title} className="fyn-card rounded-card p-6">
                <h2 className="text-[17px] font-medium text-ink">{s.title}</h2>
                <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">{s.body}</p>
              </div>
            ))}
          </div>
        </section>
      </main>
      <AppFooter
        name={name}
        note="Arc testnet only. Not an offer to invest."
        links={[
          { label: "Website", href: webUrl },
          { label: "Legal", href: `${webUrl}/legal` },
        ]}
      />
    </>
  );
}
