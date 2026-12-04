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
  {
    slug: "weekend-and-intraday-locks",
    title: "Weekend and intraday locks",
    summary: "Cover Friday's close to Monday's open, or a few hours of a trading day.",
  },
  {
    slug: "payment-schedule",
    title: "Lock a payment schedule",
    summary: "One lock per date, keys that make retries safe, and partial failures handled.",
  },
  {
    slug: "window-locks",
    title: "Use a rate in parts: window locks",
    summary: "Lock now, draw down inside a window as often as needed, settle the rest at maturity.",
  },
  {
    slug: "exit-early",
    title: "Exit a lock early",
    summary: "Compare the lock with the market, price the cancellation, then cancel.",
  },
  {
    slug: "hedge-rules",
    title: "Hedge a recurring payment automatically",
    summary: "A rule locks a share of each payroll or bill ahead of its date, every time.",
  },
] as const;
export type GuideSlug = (typeof GUIDES)[number]["slug"];
