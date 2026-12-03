export const GUIDES = [
  {
    slug: "lock-an-invoice",
    title: "Lock the rate for an invoice",
    summary: "Quote, lock with the customer's own wallet, and settle at maturity.",
  },
  {
    slug: "webhooks",
    title: "Handle webhooks safely",
    summary: "Receive events, check signatures, and cope with retries and replays.",
  },
  {
    slug: "lock-button",
    title: "Add the Lock button to your page",
    summary: "Customer tokens on your server, the widget in the browser.",
  },
  {
    slug: "sandbox-testing",
    title: "Test every outcome in the sandbox",
    summary: "Move time forward, move the market, expire quotes and force a default.",
  },
] as const;
export type GuideSlug = (typeof GUIDES)[number]["slug"];
