import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { NAV, PRODUCT } from "../lib/site";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: `${PRODUCT} docs`, template: `%s · ${PRODUCT} docs` },
  description: `Lock a USDC/EURC rate for a future payment with the ${PRODUCT} API.`,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh font-sans antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:rounded focus:bg-surface focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <header className="border-b border-line">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-4">
            <Link href="/" className="font-semibold">
              {PRODUCT} <span className="text-ink-muted">docs</span>
            </Link>
            <nav aria-label="Main" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {NAV.map((n) => (
                <Link key={n.href} href={n.href} className="text-ink-muted hover:text-ink">
                  {n.label}
                </Link>
              ))}
            </nav>
            <Link
              href="/signup"
              className="ml-auto rounded-control bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700"
            >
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
      </body>
    </html>
  );
}
