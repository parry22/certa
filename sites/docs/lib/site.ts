import { productName } from "@certa/config";

/** Whether the build was pointed at a sandbox API (the hedge demo fetches its live run only then). */
export const SANDBOX_API_CONFIGURED = Boolean(
  process.env.NEXT_PUBLIC_CERTA_SANDBOX_API_URL?.trim(),
);

/** The sandbox API the docs talk to ("Get a sandbox key", "Try it"). */
export const SANDBOX_API_URL =
  process.env.NEXT_PUBLIC_CERTA_SANDBOX_API_URL?.replace(/\/+$/, "") || "http://localhost:4000";

export const PRODUCT = productName();

/** The partner dashboard: Google sign-in there creates the organisation and its API keys. */
export const PARTNERS_URL =
  process.env.NEXT_PUBLIC_CERTA_PARTNERS_URL?.replace(/\/+$/, "") || "http://localhost:3003";

export const NAV = [
  { href: "/quickstart", label: "Quickstart" },
  { href: "/concepts", label: "Concepts" },
  { href: "/guides", label: "Guides" },
  { href: "/reference", label: "API reference" },
  { href: "/errors", label: "Errors" },
  { href: "/hedge-demo", label: "Hedge demo" },
  { href: "/changelog", label: "Changelog" },
] as const;
