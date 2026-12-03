import Link from "next/link";
import { CONTRACTS, addressUrl } from "../lib/contracts";
import { LINKS, SIGNUP_URL } from "../lib/links";
import { BrandMark } from "./site-header";

export function SiteFooter({ name }: { name: string }) {
  return (
    <footer className="border-t border-white/[0.08] bg-[#0a0a0a] py-12 sm:py-14 text-white">
      <div className="fyn-wrap">
        <div className="grid gap-14 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <Link href="/" className="inline-flex items-center gap-2.5">
              <BrandMark className="h-5 w-5" />
              <span className="font-mono-ui text-base font-medium tracking-[0.2em] uppercase">
                {name}
              </span>
            </Link>

            <p className="mt-5 max-w-sm text-[15px] leading-relaxed text-[#8c8c8c]">
              The forward FX layer for stablecoin payments. Rate locks, segregated escrow, and 24/7
              settlement in one deterministic protocol.
            </p>

            <div className="mt-6">
              <Link href="/demo?kind=demo" className="fyn-link-underline">
                <span>Book a demo</span>
                <span className="fyn-arrow" aria-hidden="true">
                  ↗
                </span>
              </Link>
            </div>

            <p className="mt-10 max-w-md text-[12px] leading-relaxed text-[#808080]">
              © {new Date().getFullYear()} {name}. Available to onboarded commercial entities
              subject to KYB verification. Indicative reference rates reflect live market pricing
              prior to execution.
            </p>
            <p className="font-mono-ui mt-3 text-[11px] tracking-[0.12em] text-[#808080] uppercase">
              Running on Arc testnet (chain 5042002): test tokens only
            </p>
          </div>

          <div className="grid grid-cols-2 gap-10 sm:grid-cols-3 lg:col-span-7">
            <div>
              <h3 className="text-[13px] font-medium text-[#808080]">Product</h3>
              <ul className="mt-4 space-y-3 text-[14px] text-white/85">
                <li>
                  <Link href="/hedging" className="transition hover:text-white">
                    Currency Hedging
                  </Link>
                </li>
                <li>
                  <Link href="/pricing" className="transition hover:text-white">
                    Indicative Pricing
                  </Link>
                </li>
                <li>
                  <Link href="/treasury" className="transition hover:text-white">
                    Treasury &amp; Pool
                  </Link>
                </li>
                <li>
                  <a href={LINKS.runway} className="transition hover:text-white">
                    Runway App
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-[13px] font-medium text-[#808080]">Platform</h3>
              <ul className="mt-4 space-y-3 text-[14px] text-white/85">
                <li>
                  <a href={LINKS.docs} className="transition hover:text-white">
                    API Docs
                  </a>
                </li>
                <li>
                  <a href={SIGNUP_URL} className="transition hover:text-white">
                    Get a sandbox key
                  </a>
                </li>
                <li>
                  <a href={LINKS.partners} className="transition hover:text-white">
                    Partner Portal
                  </a>
                </li>
                <li>
                  <a href={LINKS.pool} className="transition hover:text-white">
                    Liquidity Pool
                  </a>
                </li>
                <li>
                  <a
                    href={addressUrl(CONTRACTS.LockManager)}
                    target="_blank"
                    rel="noreferrer"
                    className="transition hover:text-white"
                  >
                    Contracts on Arc
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-[13px] font-medium text-[#808080]">Governance</h3>
              <ul className="mt-4 space-y-3 text-[14px] text-white/85">
                <li>
                  <Link href="/legal" className="transition hover:text-white">
                    Compliance Overview
                  </Link>
                </li>
                <li>
                  <Link href="/legal#terms" className="transition hover:text-white">
                    Terms of Service
                  </Link>
                </li>
                <li>
                  <Link href="/legal#risk" className="transition hover:text-white">
                    Risk Disclosure
                  </Link>
                </li>
                <li>
                  <Link href="/demo?kind=demo" className="transition hover:text-white">
                    Contact
                  </Link>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
