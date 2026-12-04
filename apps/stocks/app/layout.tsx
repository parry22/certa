import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { APP_DESCRIPTION, APP_NAME, siteOrigin } from "../lib/site";
import { MiniAppReady } from "./miniapp-ready";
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
  const origin = siteOrigin();
  // The mini app embed: how a shared link renders in the Base App and Farcaster clients.
  const embed = {
    version: "1",
    imageUrl: `${origin}/api/og`,
    button: {
      title: "Lock a price",
      action: {
        type: "launch_miniapp",
        name: APP_NAME,
        url: origin,
        splashImageUrl: `${origin}/api/icon?size=200`,
        splashBackgroundColor: "#0a0a0a",
      },
    },
  };
  return {
    title: "Stock Locks · Certa",
    description: APP_DESCRIPTION,
    metadataBase: new URL(origin),
    openGraph: { title: APP_NAME, description: APP_DESCRIPTION, images: ["/api/og"] },
    other: { "fc:miniapp": JSON.stringify(embed), "fc:frame": JSON.stringify(embed) },
  };
}

export const viewport: Viewport = {
  themeColor: "#0a0a0a",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body className="min-h-dvh bg-paper text-ink antialiased">
        <MiniAppReady />
        {children}
      </body>
    </html>
  );
}
