import type { Metadata } from "next";
import { productName } from "@certa/config";
import { RiskLimits } from "../../components/risk-limits";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";
import { LINKS } from "../../lib/links";
import { siteRiskLimits } from "../../lib/terms";

export const metadata: Metadata = {
  title: "Liquidity Pool",
  description: "Reserve capital backing active rate locks, with the pool's approved risk limits.",
};

const poolApp = LINKS.pool.replace(/\/$/, "");

export default function PoolPage() {
  const name = productName();
  const limits = siteRiskLimits();

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] text-white">
        <section className="pt-16 pb-20 sm:pt-24">
          <div className="fyn-wrap">
            <div className="max-w-2xl">
              <span className="font-mono-ui text-xs tracking-[0.16em] text-[#808080] uppercase">
                {name}Pool
              </span>
              <h1 className="fyn-h1 mt-4 text-white">
                Liquidity Pool
                <span className="block text-[#8c8c8c]">
                  Reserve capital backing active rate locks
                </span>
              </h1>
              <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-[#8c8c8c]">
                Pool capital is reserved per lock inside RiskManager before any quote executes.
                Customer deposits and matching liquidity reserves are locked per position inside
                smart contracts on Arc.
              </p>

              <div className="mt-8 flex flex-wrap gap-3">
                <a href={`${poolApp}/#waitlist`} className="fyn-pill-light">
                  <span>Join the pool waitlist</span>
                  <span aria-hidden="true">›</span>
                </a>
                <a href={poolApp} className="fyn-pill-dark">
                  <span>Open Pool App</span>
                  <span aria-hidden="true">↗</span>
                </a>
              </div>
            </div>
          </div>
        </section>

        <section
          id="limits"
          className="border-t border-white/[0.08] pt-20 pb-12"
          aria-labelledby="limits-title"
        >
          <div className="fyn-wrap grid gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <h2 id="limits-title" className="fyn-h2 text-white">
                Risk limits
                <span className="block text-[#8c8c8c]">Approved in the platform configuration</span>
              </h2>
              <p className="mt-4 text-[15px] leading-relaxed text-[#8c8c8c]">
                The Pool App shows the limits the contracts on Arc enforce, read on-chain.
              </p>
            </div>
            <div className="lg:col-span-7">
              <RiskLimits limits={limits} />
            </div>
          </div>
        </section>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
