import { productName } from "@certa/config";

/** The sandbox API the docs talk to ("Get a sandbox key", "Try it"). */
export const SANDBOX_API_URL =
  process.env.NEXT_PUBLIC_CERTA_SANDBOX_API_URL?.replace(/\/+$/, "") || "http://localhost:4000";

export const PRODUCT = productName();

export const NAV = [
  { href: "/quickstart", label: "Quickstart" },
  { href: "/concepts", label: "Concepts" },
  { href: "/guides", label: "Guides" },
  { href: "/reference", label: "API reference" },
  { href: "/errors", label: "Errors" },
  { href: "/hedge-demo", label: "Hedge demo" },
  { href: "/changelog", label: "Changelog" },
] as const;
