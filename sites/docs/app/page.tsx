import Link from "next/link";
import { PRODUCT } from "../lib/site";

const CARDS = [
  {
    href: "/signup",
    title: "Get an API key",
    body: "Continue with Google and your organisation and test key are ready. No card.",
  },
  {
    href: "/quickstart",
    title: "Quickstart",
    body: "From a key to a settled lock and its lock.settled event, in curl, TypeScript or Python.",
  },
  {
    href: "/reference",
    title: "API reference",
    body: "Every endpoint, with Try it against the sandbox.",
  },
];

export default function Home() {
  return (
    <>
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Lock a rate for a future payment</h1>
      <p className="mt-3 max-w-2xl text-ink-muted">
        {PRODUCT} gives your customer a guaranteed USDC/EURC amount for a payment due later, from
        one hour to a year ahead. Quote, lock, and at maturity the customer receives exactly what
        they locked, whatever the market did.
      </p>
      <ul className="mt-8 grid gap-4 sm:grid-cols-3">
        {CARDS.map((c) => (
          <li key={c.href}>
            <Link
              href={c.href}
              className="block h-full rounded-card border border-line bg-surface p-6 transition-colors duration-150 hover:border-white/30"
            >
              <h2 className="text-[17px] font-medium">{c.title}</h2>
              <p className="mt-2 text-sm text-ink-muted">{c.body}</p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
