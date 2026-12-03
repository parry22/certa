import type { Metadata } from "next";
import { productName } from "@certa/config";
import { PricingWorkbench } from "../../components/pricing-workbench";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";
import { eurcPerUsdc, latest } from "../../lib/market";
import { siteTerms } from "../../lib/terms";

export const metadata: Metadata = {
  title: "Indicative Pricing",
  description: "Preview forward FX rates, collateral deposits, and transparent fees for USDC/EURC.",
};

function ecbDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

const TIERS = [
  { tier: "Standard", volume: "Up to $1M / mo", fee: "0.30%", deposit: "5% escrow" },
  { tier: "Growth", volume: "$1M – $10M / mo", fee: "0.20%", deposit: "5% escrow" },
  { tier: "Enterprise", volume: "$10M+ / mo", fee: "Custom rebate", deposit: "Tailored CSA" },
];

export default function PricingPage() {
  const name = productName();
  const spot = latest();
  const rate = eurcPerUsdc(spot.usdPerEur);

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] text-white">
        <section className="pt-16 pb-20 sm:pt-24">
          <div className="fyn-wrap">
            <div className="max-w-2xl">
              <span className="font-mono-ui text-xs tracking-[0.16em] text-[#808080] uppercase">
                Indicative Pricing
              </span>
              <h1 className="fyn-h1 mt-4 text-white">
                One transparent fee,
                <span className="block text-[#8c8c8c]">
                  zero spread at settlement (partner markup may apply)
                </span>
              </h1>
              <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-[#8c8c8c]">
                Every quote separates spot, forward points, collateral deposit, and upfront fee
                before you sign.
              </p>
            </div>

            <div className="mt-12">
              <PricingWorkbench
                rateScaled={rate.scaled.toString()}
                rateDate={ecbDate(spot.date)}
                terms={siteTerms()}
                nowMs={Date.now()}
              />
            </div>
          </div>
        </section>

        <section className="border-t border-white/[0.08] pt-20 pb-12">
          <div className="fyn-wrap">
            <h2 className="fyn-h2 text-white">
              Volume pricing tiers
              <span className="block text-[#8c8c8c]">Automatic rebates as flow scales</span>
            </h2>

            <div className="mt-10 grid gap-6 md:grid-cols-3">
              {TIERS.map((t) => (
                <div key={t.tier} className="fyn-card rounded-2xl p-7">
                  <span className="font-mono-ui text-xs tracking-[0.14em] text-[#808080] uppercase">
                    {t.volume}
                  </span>
                  <h3 className="mt-3 text-xl font-medium text-white">{t.tier}</h3>
                  <p className="mt-4 text-3xl font-normal text-white">{t.fee}</p>
                  <p className="mt-2 text-[14px] text-[#8c8c8c]">{t.deposit}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
