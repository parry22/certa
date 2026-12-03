import type { Metadata } from "next";
import Link from "next/link";
import { productName } from "@certa/config";
import { formatMoney } from "@certa/money";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";
import { bpsPercent, tenorWords } from "../../lib/indicative";
import { LINKS, demoHref } from "../../lib/links";
import { HUNDRED_K, swingOf } from "../../lib/market";
import { siteTerms } from "../../lib/terms";

export const metadata: Metadata = {
  title: "For Agencies",
  description:
    "Lock an entire quarterly payroll or vendor calendar: fix future euro spend on exact maturity dates.",
};

// Every line below is the site's existing copy (home, hedging and treasury pages).
const OFFERS = [
  {
    code: "01",
    title: "Runway Schedules",
    desc: "Lock an entire quarterly payroll or vendor calendar in one workflow.",
  },
  {
    code: "02",
    title: "Forward Rate Locks",
    desc: "Fix the exact EURC payout for future USDC payables, vendor invoices, or receivables on any specific maturity date.",
  },
  {
    code: "03",
    title: "Early Mark-to-Market Exit",
    desc: "Unwind any active position before maturity at a signed mark-to-market price when cashflow dates shift.",
  },
];

export default function AgenciesPage() {
  const name = productName();
  const terms = siteTerms();
  const annualSwing = formatMoney(swingOf(HUNDRED_K).swing).replace(/\.\d{2}$/, "");

  const facts = [
    { label: "Upfront Fee", value: bpsPercent(terms.feeBps) },
    { label: "Segregated Escrow", value: bpsPercent(terms.depositBps) },
    {
      label: "Tenors",
      value: `${tenorWords(terms.minTenorSeconds)} – ${tenorWords(terms.maxTenorSeconds)}`,
    },
    { label: "Counterparty", value: terms.counterparty },
  ];

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] text-white">
        <section className="pt-16 pb-20 sm:pt-24">
          <div className="fyn-wrap">
            <div className="max-w-2xl">
              <span className="font-mono-ui text-xs tracking-[0.16em] text-[#808080] uppercase">
                Agencies &amp; Payroll
              </span>
              <h1 className="fyn-h1 mt-4 text-white">
                Fix future euro spend
                <span className="block text-[#8c8c8c]">on exact maturity dates</span>
              </h1>
              <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-[#8c8c8c]">
                Finance teams protect multi-month euro spend against USDC balances. Over the past
                year, a single $100,000 payment swung by {annualSwing} on spot markets.
              </p>

              <div className="mt-8 flex flex-wrap gap-3">
                <a href={LINKS.runway} className="fyn-pill-light">
                  <span>Open Runway App</span>
                  <span aria-hidden="true">›</span>
                </a>
                <Link href={demoHref("runway")} className="fyn-pill-dark">
                  <span>Book a demo</span>
                  <span aria-hidden="true">›</span>
                </Link>
              </div>
            </div>

            <dl className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {facts.map((f) => (
                <div key={f.label} className="fyn-card rounded-2xl px-6 py-5">
                  <dt className="font-mono-ui text-[11px] tracking-[0.14em] text-[#8c8c8c] uppercase">
                    {f.label}
                  </dt>
                  <dd className="mt-1.5 text-xl font-medium text-white">{f.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="border-t border-white/[0.08] pt-20 pb-12">
          <div className="fyn-wrap grid gap-6 md:grid-cols-3">
            {OFFERS.map((o) => (
              <div key={o.code} className="fyn-card rounded-2xl p-7 sm:p-8">
                <span className="font-mono-ui text-xs text-[#808080]">{o.code}</span>
                <h2 className="mt-4 text-2xl font-normal tracking-tight text-white">{o.title}</h2>
                <p className="mt-3 text-[14px] leading-relaxed text-[#8c8c8c]">{o.desc}</p>
              </div>
            ))}
          </div>
          <div className="fyn-wrap mt-10">
            <p className="text-[15px] text-[#8c8c8c]">Keep your existing banks and wallets.</p>
          </div>
        </section>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
