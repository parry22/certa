"use client";

import { useState } from "react";
import Link from "next/link";
import { BrandMark } from "@certa/ui";
import { format, messages } from "../lib/i18n";
import { demoHref, LINKS } from "../lib/links";
import { TrackedLink } from "./tracked-link";

// The mark lives in @certa/ui so the apps share it; re-exported for the footer.
export { BrandMark };

/** Every page of the site, in the header's order (W6). */
function navItems(t: ReturnType<typeof messages>) {
  return [
    { href: "/crypto-companies", label: t.nav.cryptoCompanies },
    { href: "/agencies", label: t.nav.agencies },
    { href: "/platforms", label: t.nav.platforms },
    { href: "/pool", label: t.nav.pool },
    { href: "/pricing", label: t.nav.pricing },
    { href: "/security", label: t.nav.security },
    { href: "/legal", label: t.nav.compliance },
    { href: "/blog", label: t.nav.blog },
  ];
}

export function SiteHeader({ name }: { name: string }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const t = messages();
  const items = navItems(t);

  return (
    <header className="sticky top-0 z-50 border-b border-white/[0.08] bg-[#0a0a0a]/90 backdrop-blur-md">
      <div className="fyn-wrap flex h-16 items-center justify-between gap-6">
        <Link
          href="/"
          className="group inline-flex items-center gap-2.5 text-white transition-opacity duration-200 hover:opacity-90"
          aria-label={format(t.header.home, { name })}
        >
          <BrandMark className="h-5 w-5" />
          <span className="font-mono-ui text-sm font-medium tracking-[0.18em] uppercase">
            {name}
          </span>
        </Link>

        <nav
          className="hidden items-center gap-5 text-[14px] text-[#8c8c8c] xl:flex"
          aria-label={t.nav.label}
        >
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="transition-colors duration-150 hover:text-white"
            >
              {item.label}
            </Link>
          ))}
          <a href={LINKS.docs} className="transition-colors duration-150 hover:text-white">
            {t.nav.apiDocs}
          </a>
        </nav>

        <div className="hidden items-center gap-5 xl:flex">
          <Link
            href={demoHref("demo")}
            className="text-[14px] font-medium text-[#8c8c8c] transition-colors duration-150 hover:text-white"
          >
            {t.header.contact}
          </Link>
          <TrackedLink
            cta="header_book_demo"
            href={demoHref("demo")}
            className="fyn-pill-light h-9 px-4 text-[13px]"
          >
            <span>{t.cta.bookDemo}</span>
            <span className="fyn-chevron" aria-hidden="true">
              ›
            </span>
          </TrackedLink>
        </div>

        <button
          type="button"
          className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 text-white transition-transform duration-150 active:scale-95 xl:hidden"
          aria-label={menuOpen ? t.header.closeMenu : t.header.openMenu}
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
        <div className="fyn-swap border-t border-white/[0.08] bg-[#0a0a0a] px-5 py-6 xl:hidden">
          <nav className="flex flex-col gap-3.5 text-[15px] text-[#8c8c8c]">
            {items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMenuOpen(false)}
                className="hover:text-white"
              >
                {item.label}
              </Link>
            ))}
            <a href={LINKS.docs} className="hover:text-white">
              {t.nav.apiDocs}
            </a>
            <TrackedLink
              cta="header_book_demo"
              href={demoHref("demo")}
              onClick={() => setMenuOpen(false)}
              className="fyn-pill-light mt-2 w-full justify-center"
            >
              <span>{t.cta.bookDemo}</span>
              <span className="fyn-chevron" aria-hidden="true">
                ›
              </span>
            </TrackedLink>
          </nav>
        </div>
      ) : null}
    </header>
  );
}
