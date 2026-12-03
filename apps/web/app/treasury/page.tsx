import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { productName } from "@certa/config";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";
import { LINKS } from "../../lib/links";
import monolithImg from "../../public/images/monolith-dark.jpg";

export const metadata: Metadata = {
  title: "Treasury & Liquidity",
  description:
    "Runway rate locks for corporate treasuries and segregated USDC liquidity pools underwriting forward FX.",
};

const TRANCHES = [
  {
    item: "Engineering Payroll (EU)",
    maturity: "15 Jan 2027",
    amount: "€45,900.00",
    state: "Locked",
  },
  {
    item: "Cloud & Infrastructure",
    maturity: "30 Jan 2027",
    amount: "€18,360.00",
    state: "Locked",
  },
  { item: "Q1 Reserve Allocation", maturity: "31 Mar 2027", amount: "€91,800.00", state: "Locked" },
];

export default function TreasuryPage() {
  const name = productName();

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] text-white">
        <section className="pt-16 pb-20 sm:pt-24">
          <div className="fyn-wrap">
            <div className="max-w-2xl">
              <span className="font-mono-ui text-xs tracking-[0.16em] text-[#737373] uppercase">
                Treasury &amp; Pool
              </span>
              <h1 className="fyn-h1 mt-4 text-white">
                Runway locks and
                <span className="block text-[#8c8c8c]">hedged reserve liquidity</span>
              </h1>
              <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-[#8c8c8c]">
                Finance teams protect multi-month euro spend against USDC balances while reserve
                underwriters earn lock fees on segregated capital.
              </p>

              <div className="mt-8 flex flex-wrap gap-3">
                <a href={LINKS.runway} className="fyn-pill-light">
                  <span>Open Runway App</span>
                  <span aria-hidden="true">›</span>
                </a>
                <a href={LINKS.pool} className="fyn-pill-dark">
                  <span>Open Pool App</span>
                  <span aria-hidden="true">›</span>
                </a>
              </div>
            </div>

            <div className="relative mt-14 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#111111] p-6 sm:p-10">
              <Image
                src={monolithImg}
                alt="Dark smoked glass monoliths on carbon surface"
                fill
                className="object-cover opacity-45"
                sizes="1240px"
              />
              <div className="relative z-10 fyn-card mx-auto max-w-3xl rounded-xl p-6 sm:p-8">
                <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                  <span className="text-sm font-medium text-white">Exposure Map · Runway</span>
                  <span className="font-mono-ui text-[11px] tracking-[0.12em] text-[#8c8c8c] uppercase">
                    3 ACTIVE TRANCHES
                  </span>
                </div>
                <div className="mt-4 divide-y divide-white/[0.06] text-[14px]">
                  {TRANCHES.map((t) => (
                    <div
                      key={t.item}
                      className="flex flex-wrap items-center justify-between gap-4 py-3.5"
                    >
                      <div>
                        <p className="font-medium text-white">{t.item}</p>
                        <p className="font-mono-ui text-xs text-[#737373]">Matures {t.maturity}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono-ui text-white">{t.amount}</p>
                        <p className="font-mono-ui text-[11px] text-[#8c8c8c] uppercase">
                          {t.state}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="pool" className="border-t border-white/[0.08] pt-20 pb-12">
          <div className="fyn-wrap grid gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <h2 className="fyn-h2 text-white">
                CertaPool
                <span className="block text-[#8c8c8c]">Returns from FX locks, not token beta</span>
              </h2>
              <p className="mt-4 text-[15px] leading-relaxed text-[#8c8c8c]">
                Liquidity providers deposit USDC into CertaPool to underwrite rate locks, earning
                hedging fees alongside underlying treasury yield while every position stays
                delta-managed.
              </p>
              <div className="mt-6">
                <Link href="/demo" className="fyn-link-underline">
                  <span>Request LP onboarding</span>
                  <span aria-hidden="true">↗</span>
                </Link>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:col-span-7">
              <div className="fyn-card rounded-2xl p-6">
                <span className="font-mono-ui text-xs text-[#737373] uppercase">
                  01 · Isolation
                </span>
                <h3 className="mt-3 text-lg font-medium text-white">1:1 Reserve Backing</h3>
                <p className="mt-2 text-[14px] text-[#8c8c8c]">
                  Pool capital is reserved per lock inside RiskManager before any quote executes.
                </p>
              </div>
              <div className="fyn-card rounded-2xl p-6">
                <span className="font-mono-ui text-xs text-[#737373] uppercase">02 · Hedging</span>
                <h3 className="mt-3 text-lg font-medium text-white">Automated Rebalancing</h3>
                <p className="mt-2 text-[14px] text-[#8c8c8c]">
                  Net exposure hedges continuously across Circle StableFX and on-chain venues.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
