import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { productName } from "@certa/config";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";
import { LINKS, SIGNUP_URL } from "../../lib/links";
import { feeCopy } from "../../lib/site-copy";
import { siteTerms } from "../../lib/terms";
import ribbedImg from "../../public/images/hero-ribbed-metal.jpg";

export const metadata: Metadata = {
  title: "Currency Hedging",
  description:
    "Forward FX rate locks, weekend liquidity bridges, schedule batching, and deterministic 24/7 settlement on testnet.",
};

const INSTRUMENTS = [
  {
    code: "01",
    id: "forwards",
    title: "Forward Rate Locks",
    tenor: "7 – 365 days",
    desc: "Fix the exact EURC payout for future USDC payables, vendor invoices, or receivables on any specific maturity date.",
  },
  {
    code: "02",
    id: "weekend",
    title: "Weekend & Intraday Bridge",
    tenor: "1 – 72 hours",
    desc: "Hold quotes across Friday close, bank holidays, and after-hours flows when traditional FX desks are offline.",
  },
  {
    code: "03",
    id: "schedules",
    title: "Schedule Batching",
    tenor: "Multi-date",
    desc: "Lock an entire quarterly payroll or loan repayment calendar where every date is protected in its own contract.",
  },
  {
    code: "04",
    id: "early-exit",
    title: "Early Mark-to-Market Exit",
    tenor: "Flexible",
    desc: "Unwind any active position before maturity at a signed mark-to-market price when cashflow dates shift.",
  },
];

const comparison = (fee: string) => [
  { dim: "Time to lock", certa: "Under 30 seconds", bank: "2 to 5 business days" },
  { dim: "Maturity dates", certa: "Any exact date or hour", bank: "Fixed month-end / IMM" },
  {
    dim: "Upfront fee",
    certa: fee,
    bank: "Opaque desk spread + wire",
  },
  { dim: "Settlement window", certa: "24/7 on-chain (testnet)", bank: "T+2 business days only" },
  { dim: "Collateral", certa: "5–10% segregated per-lock escrow", bank: "Credit lines and margin" },
];

export default function CryptoCompaniesPage() {
  const name = productName();

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] text-white">
        <section className="pt-16 pb-20 sm:pt-24">
          <div className="fyn-wrap">
            <div className="max-w-2xl">
              <span className="font-mono-ui text-xs tracking-[0.16em] text-[#808080] uppercase">
                Hedging Instruments
              </span>
              <h1 className="fyn-h1 mt-4 text-white">
                Rate certainty
                <span className="block text-[#8c8c8c]">from one hour to one year</span>
              </h1>
              <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-[#8c8c8c]">
                Keep your existing bank, exchange, and wallets. {name} locks the USDC to EURC
                exchange rate on-chain with segregated escrow and deterministic settlement.
              </p>

              <div className="mt-8 flex flex-wrap gap-3">
                <Link href="/pricing" className="fyn-pill-light">
                  <span>Open pricer</span>
                  <span aria-hidden="true">›</span>
                </Link>
                <a href={LINKS.docs} className="fyn-pill-dark">
                  <span>API specification</span>
                  <span aria-hidden="true">↗</span>
                </a>
                <a href={SIGNUP_URL} className="fyn-pill-dark">
                  <span>Get a sandbox key</span>
                  <span aria-hidden="true">↗</span>
                </a>
              </div>
            </div>

            <div className="relative mt-14 h-56 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#131313] sm:h-72">
              <Image
                src={ribbedImg}
                alt=""
                fill
                className="object-cover opacity-55"
                sizes="(max-width: 1240px) 100vw, 1240px"
              />
              <div className="relative z-10 flex h-full items-end p-7 sm:p-10">
                <div className="grid w-full gap-6 sm:grid-cols-3">
                  <div>
                    <p className="font-mono-ui text-[11px] tracking-[0.14em] text-[#8c8c8c] uppercase">
                      Corridor
                    </p>
                    <p className="mt-1 text-xl font-medium text-white">USDC / EURC</p>
                  </div>
                  <div>
                    <p className="font-mono-ui text-[11px] tracking-[0.14em] text-[#8c8c8c] uppercase">
                      Strike Options
                    </p>
                    <p className="mt-1 text-xl font-medium text-white">
                      Forward, Spot &amp; Target
                    </p>
                  </div>
                  <div>
                    <p className="font-mono-ui text-[11px] tracking-[0.14em] text-[#8c8c8c] uppercase">
                      Settlement
                    </p>
                    <p className="mt-1 text-xl font-medium text-white">
                      Deterministic 24/7 on testnet
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="border-t border-white/[0.08] py-24">
          <div className="fyn-wrap grid gap-6 sm:grid-cols-2">
            {INSTRUMENTS.map((inst) => (
              <div
                key={inst.id}
                id={inst.id}
                className="fyn-card flex flex-col justify-between rounded-2xl p-7 sm:p-8"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono-ui text-xs text-[#808080]">{inst.code}</span>
                    <span className="font-mono-ui text-[11px] tracking-[0.12em] text-[#8c8c8c] uppercase">
                      {inst.tenor}
                    </span>
                  </div>
                  <h2 className="mt-4 text-2xl font-normal tracking-tight text-white">
                    {inst.title}
                  </h2>
                  <p className="mt-3 text-[14px] leading-relaxed text-[#8c8c8c]">{inst.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section id="settlement" className="border-t border-white/[0.08] pt-20 pb-12">
          <div className="fyn-wrap">
            <h2 className="fyn-h2 text-white">
              {name} vs. traditional FX desks
              <span className="block text-[#8c8c8c]">
                Transparent execution without credit lines
              </span>
            </h2>

            <div className="mt-12 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#131313]">
              <table className="w-full border-collapse text-left text-[14px]">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[#808080]">
                    <th className="px-6 py-4 font-medium">Dimension</th>
                    <th className="px-6 py-4 font-medium text-white">{name}</th>
                    <th className="px-6 py-4 font-medium">Bank FX Desk</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {comparison(feeCopy(siteTerms()).comparison).map((row) => (
                    <tr key={row.dim}>
                      <td className="px-6 py-4 text-[#8c8c8c]">{row.dim}</td>
                      <td className="px-6 py-4 font-medium text-white">{row.certa}</td>
                      <td className="px-6 py-4 text-[#808080]">{row.bank}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
