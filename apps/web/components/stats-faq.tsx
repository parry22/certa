import { productName } from "@certa/config";
import { messages } from "../lib/i18n";
import { feeCopy } from "../lib/site-copy";
import { siteTerms } from "../lib/terms";
import { TrackedLink } from "./tracked-link";

const stats = (fee: string) => [
  { figure: "< 30 s", label: "Quote, sign, and lock on-chain vs. days at a bank FX desk" },
  {
    figure: fee,
    label:
      "Transparent upfront fee with zero spread added at settlement (partner markup may apply)",
  },
  {
    figure: "24/7",
    label: "Continuous Arc settlement on testnet, including weekends and holidays",
  },
  { figure: "0.00", label: "Difference between locked and delivered payout at maturity" },
];

const faq = (name: string, faqPricing: string) => [
  {
    q: "What pairs and tenors can we hedge?",
    a: `${name} supports USDC and EURC forward rate locks from 1 hour over weekends up to 365 days on any exact date, settled 24/7 on Arc (on testnet).`,
  },
  {
    q: "How is a forward lock priced?",
    a: faqPricing,
  },
  {
    q: "What happens if the rate moves in our favor?",
    a: "You receive the exact locked amount at maturity. If your timing changes early, you can exit at a signed mark-to-market price.",
  },
  {
    q: "Do we need to change our bank or exchange?",
    a: "No. Keep your existing banks, exchanges, and custody setup. Creating a lock only requires an onboarded Arc address holding USDC.",
  },
  {
    q: "Is there an API for fintechs and platforms?",
    a: "Yes. Quote, Lock, and Settle run over three REST calls with 6-decimal integer minor units, webhooks, and configurable 0–5% partner markup.",
  },
];

export function StatsFaq() {
  const fee = feeCopy(siteTerms());
  const STATS = stats(fee.figure);
  const FAQ = faq(productName(), fee.faqPricing);
  return (
    <div className="bg-[#0a0a0a]">
      {/* 2x2 Bordered Metric Grid */}
      <section className="border-t border-white/[0.08] py-24" aria-labelledby="stats-title">
        <div className="fyn-wrap">
          <div className="fyn-reveal max-w-xl">
            <h2 id="stats-title" className="fyn-h2 text-white">
              Deterministic by construction
              <span className="block text-[#8c8c8c]">Built for speed, not bank hours</span>
            </h2>
          </div>

          <div className="fyn-reveal mt-12 grid overflow-hidden rounded-2xl border border-white/[0.09] sm:grid-cols-2">
            {STATS.map((s, idx) => (
              <div
                key={s.figure}
                className={`group bg-[#111111] p-8 transition-colors duration-200 hover:bg-[#151515] sm:p-10 ${
                  idx % 2 === 0 ? "sm:border-r sm:border-white/[0.08]" : ""
                } ${idx < 2 ? "border-b border-white/[0.08]" : ""} ${
                  idx === 2 ? "border-b border-white/[0.08] sm:border-b-0" : ""
                }`}
              >
                <p className="text-4xl font-normal tracking-tight text-white transition-transform duration-200 ease-out group-hover:translate-x-1 sm:text-5xl">
                  {s.figure}
                </p>
                <p className="mt-3 max-w-xs text-[14px] leading-relaxed text-[#8c8c8c]">
                  {s.label}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Good to know FAQ */}
      <section className="border-t border-white/[0.08] pt-20 pb-12" aria-labelledby="faq-title">
        <div className="fyn-wrap grid gap-12 lg:grid-cols-12">
          <div className="fyn-reveal lg:col-span-4 lg:sticky lg:top-24 lg:self-start">
            <h2 id="faq-title" className="fyn-h2 text-white">
              Good to know
            </h2>
            <p className="mt-3 text-[15px] text-[#8c8c8c]">
              Pricing, collateral custody, and platform API integration.
            </p>
            <div className="mt-6">
              <TrackedLink cta="faq_book_demo" href="/demo?kind=demo" className="fyn-pill-light">
                <span>{messages().cta.bookDemo}</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </TrackedLink>
            </div>
          </div>

          <div className="space-y-2.5 lg:col-span-8">
            {FAQ.map((item, i) => (
              <details
                key={item.q}
                name="certa-faq"
                open={i === 0}
                className="group fyn-card fyn-reveal rounded-xl p-6 transition-[border-color,background-color] duration-200 hover:border-white/20 open:bg-[#161616]"
                style={{ ["--stagger" as string]: Math.min(i, 3) }}
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[16px] font-medium text-white">
                  <span>{item.q}</span>
                  <span
                    className="relative flex h-5 w-5 shrink-0 items-center justify-center text-[#8c8c8c]"
                    aria-hidden="true"
                  >
                    <span className="absolute h-[1.5px] w-3 bg-current" />
                    <span className="absolute h-3 w-[1.5px] bg-current transition-transform duration-200 ease-out group-open:rotate-90 group-open:opacity-0" />
                  </span>
                </summary>
                <p className="fyn-swap mt-3 max-w-2xl text-[14px] leading-relaxed text-[#8c8c8c]">
                  {item.a}
                </p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
