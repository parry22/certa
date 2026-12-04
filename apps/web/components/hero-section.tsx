import Image from "next/image";
import { heroCtas } from "../lib/hero";
import { messages } from "../lib/i18n";
import { heroExample } from "../lib/site-copy";
import { siteTerms } from "../lib/terms";
import heroMetal from "../public/images/metal-flutes-2.jpg";
import { TrackedLink } from "./tracked-link";

// The market rate wanders; the locked rate does not. Same viewBox for both lines.
const MARKET_LINE =
  "M 0 52 C 40 30, 70 70, 110 58 C 150 46, 175 20, 215 34 C 255 48, 280 82, 320 70 C 360 58, 385 28, 425 40 C 465 52, 490 86, 530 74 C 560 66, 580 50, 600 56";
const LOCKED_Y = 46;

export function HeroSection() {
  const t = messages();
  const ex = heroExample(siteTerms());
  const figures = [
    { value: "1h – 365d", label: "Lock length" },
    { value: "24/7", label: "Settlement" },
    { value: ex.feePercent, label: "Upfront fee" },
  ];
  return (
    <section className="bg-[#0a0a0a] pt-14 pb-20 sm:pt-20 sm:pb-24" aria-labelledby="hero-title">
      <div className="fyn-wrap">
        <div className="max-w-2xl">
          <h1 id="hero-title" className="fyn-h1 fyn-enter-1 text-white">
            {t.hero.title}
            <span className="block text-[#8c8c8c]">{t.hero.titleLine2}</span>
          </h1>
          <p className="fyn-enter-2 mt-5 max-w-xl text-[17px] leading-relaxed text-[#8c8c8c]">
            {t.hero.subline}
          </p>

          <div className="fyn-enter-2 mt-8 flex flex-wrap items-center gap-3">
            {heroCtas(t).map((c, i) => (
              <TrackedLink
                key={c.cta}
                cta={c.cta}
                href={c.href}
                className={i === 0 ? "fyn-pill-light" : "fyn-pill-dark"}
              >
                <span>{c.label}</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </TrackedLink>
            ))}
          </div>
        </div>

        <div className="fyn-enter-3 relative mt-14 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#111111] p-6 sm:p-10 lg:p-12">
          <Image
            src={heroMetal}
            alt=""
            fill
            priority
            className="object-cover opacity-55"
            sizes="(max-width: 1240px) 100vw, 1240px"
          />
          <div
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0a0a0a]/85 via-[#0a0a0a]/25 to-transparent"
            aria-hidden="true"
          />

          <div className="fyn-card relative z-10 mx-auto max-w-3xl rounded-xl p-6 sm:p-9">
            {/* You send → you receive: the whole product in one line. */}
            <div className="grid items-center gap-4 sm:grid-cols-[1fr_auto_1fr]">
              <div>
                <p className="text-[13px] text-[#8c8c8c]">You send</p>
                <p className="mt-1 text-3xl font-normal tracking-tight text-white sm:text-4xl">
                  {ex.notional}
                  <span className="font-mono-ui ml-2 text-sm text-[#808080]">USDC</span>
                </p>
              </div>
              <div
                className="flex h-11 w-11 items-center justify-center rounded-full border border-white/[0.16] text-white sm:mx-4"
                aria-hidden="true"
              >
                <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5">
                  <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" />
                  <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" />
                </svg>
              </div>
              <div className="sm:text-right">
                <p className="text-[13px] text-[#8c8c8c]">You receive, guaranteed</p>
                <p className="mt-1 text-3xl font-normal tracking-tight text-white sm:text-4xl">
                  {ex.receive}
                  <span className="font-mono-ui ml-2 text-sm text-[#808080]">EURC</span>
                </p>
              </div>
            </div>

            {/* Market moves, your rate does not. */}
            <div className="relative mt-8 h-28 w-full">
              <svg
                viewBox="0 0 600 100"
                preserveAspectRatio="none"
                className="h-full w-full overflow-visible"
                role="img"
                aria-label="The market rate moves up and down; your locked rate stays flat"
              >
                <path
                  d={MARKET_LINE}
                  fill="none"
                  stroke="rgba(255,255,255,0.35)"
                  strokeWidth="1.5"
                  strokeDasharray="4 5"
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  d={`M 0 ${LOCKED_Y} L 600 ${LOCKED_Y}`}
                  pathLength={1}
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth="2"
                  className="fyn-chart-line"
                />
              </svg>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-[12px] text-[#8c8c8c]">
              <span className="inline-flex items-center gap-2">
                <span className="h-0.5 w-5 bg-white" aria-hidden="true" />
                Your rate · {ex.rate}
              </span>
              <span className="inline-flex items-center gap-2">
                <span
                  className="h-0 w-5 border-t border-dashed border-white/40"
                  aria-hidden="true"
                />
                Market rate
              </span>
              <span className="font-mono-ui ml-auto rounded-full border border-white/[0.16] px-2 py-0.5 text-[10px] tracking-[0.14em] text-white/70 uppercase">
                Example
              </span>
            </div>

            <dl className="mt-8 grid grid-cols-3 gap-4 border-t border-white/[0.08] pt-6">
              {figures.map((f) => (
                <div key={f.label} className="flex flex-col-reverse">
                  <dt className="mt-1 text-[12px] text-[#808080]">{f.label}</dt>
                  <dd className="text-xl font-normal tracking-tight text-white sm:text-2xl">
                    {f.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </div>
    </section>
  );
}
