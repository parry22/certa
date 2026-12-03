import Image from "next/image";
import { productName } from "@certa/config";
import { heroCtas } from "../lib/hero";
import { messages } from "../lib/i18n";
import { depositLine, heroExample } from "../lib/site-copy";
import { siteTerms } from "../lib/terms";
import heroMetal from "../public/images/metal-flutes-2.jpg";
import { TrackedLink } from "./tracked-link";

const CHART_POINTS =
  "M 0 68 C 55 66, 100 58, 150 54 C 202 50, 240 57, 290 46 C 340 36, 386 42, 442 31 C 498 21, 544 25, 600 16";
const CHART_AREA = `${CHART_POINTS} L 600 92 L 0 92 Z`;

// Example rows at the example rate (lock 1 on Arc testnet), not records: the card says so.
const RECENT_LOCKS = [
  { label: "Payroll lock · 30d", pair: "USDC → EURC", amount: "€45,900.00", status: "Active" },
  { label: "Weekend bridge · 48h", pair: "USDC → EURC", amount: "€22,950.00", status: "Settled" },
  { label: "Supplier bill · 90d", pair: "USDC → EURC", amount: "€18,360.00", status: "Active" },
];

export function HeroSection() {
  const name = productName();
  const t = messages();
  const terms = siteTerms();
  const ex = heroExample(terms);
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

        {/* Wide 3D dark metallic showcase frame */}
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

          <div className="relative z-10 grid gap-6 lg:grid-cols-12 lg:items-center">
            {/* Left: Live dashboard preview */}
            <div className="fyn-card rounded-xl p-6 transition-colors duration-200 hover:border-white/[0.16] sm:p-7 lg:col-span-7">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <span className="flex items-center gap-2.5">
                  <span className="font-mono-ui text-xs tracking-[0.16em] text-white/85 uppercase">
                    {name} · Treasury
                  </span>
                  <span className="font-mono-ui rounded-full border border-white/[0.16] px-2 py-0.5 text-[10px] tracking-[0.14em] text-white/85 uppercase">
                    Example
                  </span>
                </span>
                <span className="font-mono-ui inline-flex items-center gap-2 text-[11px] tracking-[0.14em] text-[#808080] uppercase">
                  <span className="relative flex h-2 w-2" aria-hidden="true">
                    <span className="fyn-live-pulse absolute inline-flex h-full w-full rounded-full bg-white" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-white/80" />
                  </span>
                  USDC / EURC · 24/7 on testnet
                </span>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3">
                <div className="col-span-2 sm:col-span-1">
                  <p className="font-mono-ui text-[10px] tracking-[0.14em] text-[#808080] uppercase">
                    Locked Notional
                  </p>
                  <p className="mt-1 text-xl font-medium text-white sm:text-2xl">{ex.notional}</p>
                  <p className="mt-0.5 text-[11px] text-[#808080]">0.00 settlement variance</p>
                </div>
                <div>
                  <p className="font-mono-ui text-[10px] tracking-[0.14em] text-[#808080] uppercase">
                    Guaranteed
                  </p>
                  <p className="mt-1 text-xl font-medium text-white sm:text-2xl">{ex.receive}</p>
                  <p className="mt-0.5 text-[11px] text-[#808080]">at {ex.rate}</p>
                </div>
                <div>
                  <p className="font-mono-ui text-[10px] tracking-[0.14em] text-[#808080] uppercase">
                    Upfront Fee
                  </p>
                  <p className="mt-1 text-xl font-medium text-white sm:text-2xl">{ex.feePercent}</p>
                  <p className="mt-0.5 text-[11px] text-[#808080]">{ex.fee} in USDC</p>
                </div>
              </div>

              {/* The brief's rule: fee, deposit, settlement date and counterparty beside the rate. */}
              <dl className="mt-5 grid grid-cols-1 gap-x-4 gap-y-1.5 border-t border-white/[0.08] pt-4 text-[12px] sm:grid-cols-3">
                <div className="flex justify-between gap-2 sm:block">
                  <dt className="text-[#808080]">Deposit</dt>
                  <dd className="text-white/90">
                    {ex.depositPercent} · {ex.deposit}
                  </dd>
                </div>
                <div className="flex justify-between gap-2 sm:block">
                  <dt className="text-[#808080]">Settles</dt>
                  <dd className="text-white/90">{ex.settles}</dd>
                </div>
                <div className="flex justify-between gap-2 sm:block">
                  <dt className="text-[#808080]">Counterparty</dt>
                  <dd className="text-white/90">{ex.counterparty}</dd>
                </div>
              </dl>

              <div className="relative mt-6 h-24 w-full">
                <svg
                  viewBox="0 0 600 92"
                  preserveAspectRatio="none"
                  className="h-full w-full overflow-visible"
                  role="img"
                  aria-label="Locked forward payout trajectory"
                >
                  <defs>
                    <linearGradient id="fynArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgba(255,255,255,0.22)" />
                      <stop offset="100%" stopColor="rgba(255,255,255,0)" />
                    </linearGradient>
                  </defs>
                  <path d={CHART_AREA} fill="url(#fynArea)" className="fyn-chart-area" />
                  <path
                    d={CHART_POINTS}
                    pathLength={1}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth="1.75"
                    vectorEffect="non-scaling-stroke"
                    className="fyn-chart-line"
                  />
                </svg>
                <span
                  className="pointer-events-none absolute top-[17.4%] right-0 flex h-3 w-3 translate-x-1/2 -translate-y-1/2 items-center justify-center"
                  aria-hidden="true"
                >
                  <span className="fyn-live-pulse absolute inline-flex h-full w-full rounded-full bg-white/60" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-white" />
                </span>
              </div>

              <p className="font-mono-ui mt-4 text-[10px] tracking-[0.14em] text-[#808080] uppercase">
                Example locks
              </p>
              <div className="mt-2 divide-y divide-white/[0.06] border-t border-white/[0.06] pt-2 text-[13px]">
                {RECENT_LOCKS.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between rounded-md px-1.5 py-2.5 transition-colors duration-150 hover:bg-white/[0.03]"
                  >
                    <div>
                      <span className="font-medium text-white/90">{row.label}</span>
                      <span className="font-mono-ui ml-3 text-[11px] text-[#808080]">
                        {row.pair}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono-ui text-white/90">{row.amount}</span>
                      <span className="font-mono-ui text-[10px] uppercase tracking-[0.1em] text-[#808080]">
                        {row.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-[11px] leading-relaxed text-[#808080]">{ex.note}</p>
            </div>

            {/* Right: Floating summary panel */}
            <div className="rounded-xl border border-white/[0.09] bg-[#131313]/95 p-7 transition-colors duration-200 hover:border-white/[0.16] sm:p-8 lg:col-span-5">
              <h2 className="text-xl font-normal tracking-tight text-white sm:text-2xl">
                Hold your rate in one place.
              </h2>
              <p className="mt-2.5 text-[15px] leading-relaxed text-[#8c8c8c]">
                Stablecoin quotes expire in seconds. Lock USDC to EURC for hours, weekends, or
                months.
              </p>

              <ul className="mt-6 space-y-3 border-t border-white/[0.08] pt-5 text-[14px] text-white/80">
                <li className="flex items-center gap-2.5 transition-transform duration-150 hover:translate-x-0.5">
                  <span className="text-[#8c8c8c]">✓</span>
                  Tenors from 1 hour up to 365 days on testnet
                </li>
                <li className="flex items-center gap-2.5 transition-transform duration-150 hover:translate-x-0.5">
                  <span className="text-[#8c8c8c]">✓</span>
                  {depositLine(terms)}
                </li>
                <li className="flex items-center gap-2.5 transition-transform duration-150 hover:translate-x-0.5">
                  <span className="text-[#8c8c8c]">✓</span>
                  Keep your existing banks and wallets
                </li>
                <li className="flex items-center gap-2.5 transition-transform duration-150 hover:translate-x-0.5">
                  <span className="text-[#8c8c8c]">✓</span>
                  24/7 settlement on testnet with three REST calls
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
