import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { productName } from "@certa/config";
import "./globals.css";

export function generateMetadata(): Metadata {
  const name = productName();
  return {
    title: { default: `${name}: forward FX for stablecoin payments`, template: `%s · ${name}` },
    description:
      "Lock a USDC to EURC rate today for a payment up to 60 days out. Signed quotes, on-chain collateral and exact settlement on Arc.",
  };
}

export const viewport: Viewport = { themeColor: "#161c1a", colorScheme: "dark" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="site" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://api.fontshare.com" />
        <link rel="preconnect" href="https://cdn.fontshare.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://api.fontshare.com/v2/css?f[]=switzer@400,500,600&display=swap"
        />
      </head>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
