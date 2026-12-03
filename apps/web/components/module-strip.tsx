import Link from "next/link";
import { LINKS } from "../lib/links";

const MODULES = [
  {
    title: "Forward Locks",
    desc: "Fix USDC to EURC payouts on any exact maturity from 7 to 365 days.",
    href: "/crypto-companies",
    motif: (
      <svg viewBox="0 0 120 80" fill="none" className="h-20 w-28 text-white/75" aria-hidden="true">
        <circle
          cx="48"
          cy="40"
          r="24"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-ring-left"
        />
        <circle
          cx="72"
          cy="40"
          r="24"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-ring-right"
        />
      </svg>
    ),
  },
  {
    title: "Weekend Bridge",
    desc: "Hold quotes from Friday close through Monday open across bank holidays.",
    href: "/crypto-companies#weekend",
    motif: (
      <svg viewBox="0 0 120 80" fill="none" className="h-20 w-28 text-white/75" aria-hidden="true">
        <rect
          x="22"
          y="20"
          width="52"
          height="34"
          rx="4"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-frame-a"
        />
        <rect
          x="46"
          y="28"
          width="52"
          height="34"
          rx="4"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-frame-b"
        />
      </svg>
    ),
  },
  {
    title: "Runway Schedules",
    desc: "Lock an entire quarterly payroll or vendor calendar in one workflow.",
    href: "/agencies",
    motif: (
      <svg viewBox="0 0 120 80" fill="none" className="h-20 w-28 text-white/75" aria-hidden="true">
        <rect x="24" y="18" width="72" height="44" rx="4" stroke="currentColor" strokeWidth="1" />
        <line
          x1="24"
          y1="32"
          x2="96"
          y2="32"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-line-1"
        />
        <line
          x1="24"
          y1="47"
          x2="96"
          y2="47"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-line-2"
        />
      </svg>
    ),
  },
  {
    title: "Indicative Pricer",
    desc: "Preview guaranteed EURC payouts, escrow deposits, and upfront fees.",
    href: "/pricing",
    motif: (
      <svg viewBox="0 0 120 80" fill="none" className="h-20 w-28 text-white/75" aria-hidden="true">
        <rect
          x="26"
          y="48"
          width="12"
          height="16"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-bar-1"
        />
        <rect
          x="46"
          y="38"
          width="12"
          height="26"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-bar-2"
        />
        <rect
          x="66"
          y="26"
          width="12"
          height="38"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-bar-3"
        />
        <rect
          x="86"
          y="16"
          width="12"
          height="48"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-bar-4"
        />
      </svg>
    ),
  },
  {
    title: "Segregated Escrow",
    desc: "Customer deposits isolated per lock on-chain, never on a balance sheet.",
    href: "/legal#counterparty",
    motif: (
      <svg viewBox="0 0 120 80" fill="none" className="h-20 w-28 text-white/75" aria-hidden="true">
        <path
          d="M60 14L88 26V44C88 57 75 65 60 69C45 65 32 57 32 44V26L60 14Z"
          stroke="currentColor"
          strokeWidth="1"
        />
        <circle
          cx="60"
          cy="41"
          r="8"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-shield-core"
        />
      </svg>
    ),
  },
  {
    title: "Liquidity Pool",
    desc: "Reserve capital backing active rate locks and earning protocol fees.",
    href: "/pool",
    motif: (
      <svg viewBox="0 0 120 80" fill="none" className="h-20 w-28 text-white/75" aria-hidden="true">
        <circle cx="60" cy="40" r="24" stroke="currentColor" strokeWidth="1" />
        <circle
          cx="60"
          cy="40"
          r="14"
          stroke="currentColor"
          strokeWidth="1"
          className="mod-pool-mid"
        />
        <circle cx="60" cy="40" r="4" fill="currentColor" className="mod-pool-core" />
      </svg>
    ),
  },
  {
    title: "Partner API",
    desc: "Three REST calls, signed webhooks, and configurable 0–5% platform markup.",
    href: LINKS.docs,
    external: true,
    motif: (
      <svg viewBox="0 0 120 80" fill="none" className="h-20 w-28 text-white/75" aria-hidden="true">
        <path
          d="M40 28L26 40L40 52"
          stroke="currentColor"
          strokeWidth="1.2"
          className="mod-code-left"
        />
        <path
          d="M80 28L94 40L80 52"
          stroke="currentColor"
          strokeWidth="1.2"
          className="mod-code-right"
        />
        <line
          x1="66"
          y1="22"
          x2="54"
          y2="58"
          stroke="currentColor"
          strokeWidth="1.2"
          className="mod-code-slash"
        />
      </svg>
    ),
  },
  {
    title: "Early Exit",
    desc: "Unwind open locks ahead of maturity at a signed mark-to-market price.",
    href: "/crypto-companies#early-exit",
    motif: (
      <svg viewBox="0 0 120 80" fill="none" className="h-20 w-28 text-white/75" aria-hidden="true">
        <path
          d="M30 40H90M74 26L90 40L74 54"
          stroke="currentColor"
          strokeWidth="1.1"
          className="mod-exit-arrow"
        />
      </svg>
    ),
  },
];

export function ModuleStrip() {
  return (
    <section
      className="border-t border-white/[0.08] bg-[#0a0a0a] py-24"
      aria-labelledby="mod-title"
    >
      <div className="fyn-wrap">
        <div className="fyn-reveal max-w-xl">
          <h2 id="mod-title" className="fyn-h2 text-white">
            Everything you need to hedge FX
            <span className="block text-[#8c8c8c]">One protocol, from quote to settlement</span>
          </h2>
          <p className="mt-4 text-[15px] leading-relaxed text-[#8c8c8c]">
            Start with weekend rate locks or corporate runway schedules, and expand into embedded
            API payouts as your volume grows.
          </p>
          <div className="mt-6">
            <Link href="/crypto-companies" className="fyn-link-underline">
              <span>Explore all features</span>
              <span className="fyn-arrow" aria-hidden="true">
                ↗
              </span>
            </Link>
          </div>
        </div>
      </div>

      <div className="fyn-wrap mt-12">
        <div className="no-scrollbar flex gap-4 overflow-x-auto pb-4">
          {MODULES.map((mod, idx) => {
            const inner = (
              <>
                <div className="mod-motif flex h-44 items-center justify-center rounded-xl bg-[#0e0e0e] transition-colors duration-200 group-hover:bg-[#121212]">
                  {mod.motif}
                </div>
                <div className="mt-5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[17px] font-medium text-white">{mod.title}</h3>
                    <span
                      className="inline-block text-sm text-[#808080] transition-transform duration-200 ease-out group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-white"
                      aria-hidden="true"
                    >
                      ↗
                    </span>
                  </div>
                  <p className="mt-2 text-[14px] leading-relaxed text-[#8c8c8c]">{mod.desc}</p>
                </div>
              </>
            );

            const cls =
              "group fyn-card fyn-reveal flex w-[275px] shrink-0 flex-col justify-between rounded-2xl p-5 transition-[border-color,transform] duration-200 hover:-translate-y-1 hover:border-white/25";

            return mod.external ? (
              <a
                key={mod.title}
                href={mod.href}
                className={cls}
                style={{ ["--stagger" as string]: Math.min(idx, 4) }}
              >
                {inner}
              </a>
            ) : (
              <Link
                key={mod.title}
                href={mod.href}
                className={cls}
                style={{ ["--stagger" as string]: Math.min(idx, 4) }}
              >
                {inner}
              </Link>
            );
          })}
        </div>

        <div className="font-mono-ui mt-6 flex items-center justify-between text-[11px] tracking-[0.14em] text-[#808080] uppercase">
          <span>• Scroll horizontally to explore</span>
          <span>08 Modules</span>
        </div>
      </div>
    </section>
  );
}
