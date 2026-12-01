import type { Metadata } from "next";
import type { ReactNode } from "react";
import { productName } from "@certa/config";
import "./globals.css";

export function generateMetadata(): Metadata {
  const name = productName();
  return { title: { default: "Partner dashboard · " + name, template: "%s · " + name } };
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
