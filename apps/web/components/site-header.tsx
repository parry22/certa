"use client";

import { useState } from "react";
import Link from "next/link";
import { LINKS } from "../lib/links";

/** The site's mark; the footer imports it from here. */
export function BrandMark({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 5.5H18.5M5 5.5V18.5M5 12H14.5M5 18.5H18.5"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="square"
      />
      <circle
        cx="18.5"
        cy="12"
        r="1.75"
        fill="currentColor"
        className="transition-transform duration-200 ease-out group-hover:scale-125 motion-reduce:transition-none"
        style={{ transformBox: "fill-box", transformOrigin: "center" }}
      />
    </svg>
  );
}

export function SiteHeader({ name }: { name: string }) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="sticky top-0 z-50 border-b border-white/[0.08] bg-[#0a0a0a]/90 backdrop-blur-md">
      <div className="fyn-wrap flex h-16 items-center justify-between gap-6">
        <Link
          href="/"
          className="group inline-flex items-center gap-2.5 text-white transition-opacity duration-200 hover:opacity-90"
          aria-label={`${name} home`}
        >
          <BrandMark className="h-5 w-5" />
          <span className="font-mono-ui text-sm font-medium tracking-[0.18em] uppercase">
            {name}
          </span>
        </Link>

        <nav
          className="hidden items-center gap-7 text-[14px] text-[#8c8c8c] lg:flex"
          aria-label="Primary"
        >
          <Link href="/hedging" className="transition-colors duration-150 hover:text-white">
            Hedging
          </Link>
          <Link href="/pricing" className="transition-colors duration-150 hover:text-white">
            Pricing
          </Link>
          <Link href="/treasury" className="transition-colors duration-150 hover:text-white">
            Treasury
          </Link>
          <Link href="/legal" className="transition-colors duration-150 hover:text-white">
            Compliance
          </Link>
          <a href={LINKS.docs} className="transition-colors duration-150 hover:text-white">
            API Docs
          </a>
        </nav>

        <div className="hidden items-center gap-5 lg:flex">
          <Link
            href="/demo"
            className="text-[14px] font-medium text-[#8c8c8c] transition-colors duration-150 hover:text-white"
          >
            Contact
          </Link>
          <Link href="/demo" className="fyn-pill-light h-9 px-4 text-[13px]">
            <span>Get Started</span>
            <span className="fyn-chevron" aria-hidden="true">
              ›
            </span>
          </Link>
        </div>

        <button
          type="button"
          className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 text-white transition-transform duration-150 active:scale-95 lg:hidden"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
        >
          <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
            {menuOpen ? (
              <path
                d="M5 5l10 10M15 5L5 15"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            ) : (
              <path
                d="M3 6h14M3 10h14M3 14h14"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            )}
          </svg>
        </button>
      </div>

      {menuOpen ? (
        <div className="fyn-swap border-t border-white/[0.08] bg-[#0a0a0a] px-5 py-6 lg:hidden">
          <nav className="flex flex-col gap-3.5 text-[15px] text-[#8c8c8c]">
            <Link href="/hedging" onClick={() => setMenuOpen(false)} className="hover:text-white">
              Hedging
            </Link>
            <Link href="/pricing" onClick={() => setMenuOpen(false)} className="hover:text-white">
              Pricing
            </Link>
            <Link href="/treasury" onClick={() => setMenuOpen(false)} className="hover:text-white">
              Treasury
            </Link>
            <Link href="/legal" onClick={() => setMenuOpen(false)} className="hover:text-white">
              Compliance
            </Link>
            <a href={LINKS.docs} className="hover:text-white">
              API Docs
            </a>
            <Link
              href="/demo"
              onClick={() => setMenuOpen(false)}
              className="fyn-pill-light mt-2 w-full justify-center"
            >
              <span>Get Started</span>
              <span className="fyn-chevron" aria-hidden="true">
                ›
              </span>
            </Link>
          </nav>
        </div>
      ) : null}
    </header>
  );
}
