import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";
import { BrandMark } from "@certa/ui";
import { Umami } from "../components/umami";
import { NAV, PRODUCT } from "../lib/site";
import "./globals.css";

// The site's type and look, shared by every app (design system in @certa/ui).
const geistSans = Geist({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-geist-sans",
  display: "swap",
});

const geistMono = Geist_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-geist-mono",
  display: "swap",
});

export const viewport: Viewport = { themeColor: "#0a0a0a", colorScheme: "dark" };

export const metadata: Metadata = {
  title: { default: `${PRODUCT} docs`, template: `%s · ${PRODUCT} docs` },
  description: `Lock a USDC/EURC rate for a future payment with the ${PRODUCT} API.`,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body className="min-h-dvh font-sans antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:rounded focus:bg-surface focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <header className="sticky top-0 z-50 border-b border-line bg-paper/90 backdrop-blur-md">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-4">
            <Link
              href="/"
              className="group inline-flex items-center gap-2.5"
              aria-label={`${PRODUCT} docs home`}
            >
              <BrandMark className="h-5 w-5" />
              <span className="font-mono-ui text-sm font-medium tracking-[0.18em] uppercase">
                {PRODUCT}
              </span>
              <span className="text-[14px] text-ink-muted">docs</span>
            </Link>
            <nav aria-label="Main" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {NAV.map((n) => (
                <Link key={n.href} href={n.href} className="text-ink-muted hover:text-ink">
                  {n.label}
                </Link>
              ))}
            </nav>
            <Link href="/signup" className="fyn-pill-light ml-auto h-9 px-4 text-[13px]">
              Get a sandbox key
            </Link>
          </div>
        </header>
        <main id="main" className="mx-auto max-w-5xl px-4 py-10">
          {children}
        </main>
        <footer className="border-t border-line">
          <div className="mx-auto flex max-w-5xl flex-wrap gap-x-6 gap-y-2 px-4 py-6 text-sm text-ink-muted">
            <Link href="/changelog">Changelog</Link>
            <Link href="/errors">Errors</Link>
            <Link href="/sandbox-terms">Sandbox terms</Link>
            <span>Sandbox runs on Arc testnet with test tokens only.</span>
          </div>
        </footer>
        <Umami />
      </body>
    </html>
  );
}
