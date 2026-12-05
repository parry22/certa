import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { productName } from "@certa/config";
import { Umami } from "../components/umami";
import { DEFAULT_LOCALE } from "../lib/i18n";
import "./globals.css";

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

export function generateMetadata(): Metadata {
  const name = productName();
  return {
    title: {
      default: `Meet ${name} · Forward FX for stablecoin payments`,
      template: `%s · ${name}`,
    },
    description:
      "Institutional currency hedging for stablecoin payments. Lock USDC and EURC forward rates from 1 hour to 365 days with segregated on-chain escrow and 24/7 settlement.",
  };
}

export const viewport: Viewport = {
  themeColor: "#0a0a0a",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang={DEFAULT_LOCALE}
      data-theme="site"
      // globals.css sets smooth scrolling; this lets Next turn it off during navigation, so a
      // link clicked low on a page (the footer) opens the next page at its top.
      data-scroll-behavior="smooth"
      className={`${geistSans.variable} ${geistMono.variable}`}
      suppressHydrationWarning
    >
      <body className="min-h-dvh bg-[#0a0a0a] text-white antialiased">
        {children}
        <Umami />
      </body>
    </html>
  );
}
