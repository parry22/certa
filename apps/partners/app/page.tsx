import Link from "next/link";
import { productName } from "@certa/config";
import { parseMoney } from "@certa/money";
import { AppFooter, Badge, LockSummary, Money } from "@certa/ui";
import { PublicHeader } from "../components/public-header";
import { session } from "../lib/certa";
import { DOCS_URL, WEB_URL } from "../lib/links";

const SNIPPET = `const quote = await certa.quotes.create({
  customerId,
  pair: "USDC/EURC",
  side: "sell_base",
  usdcNotional: "10000000000",
  tenorSeconds: 2592000,
  markupBps: 25,
});`;

const STEPS = [
  {
    title: "Sandbox key",
    body: "Create a sandbox account here and get an sk_test_ key on screen.",
  },
  { title: "Quote and lock", body: "One call quotes, one call locks. Webhooks report each step." },
  {
    title: "Earn on every lock",
    body: "Add 0–5% to any quote; it is paid to you when the lock is created.",
  },
];

export default async function Home() {
  const name = productName();
  const webUrl = WEB_URL;
  const docsUrl = DOCS_URL;
  const signedIn = (await session()) !== null;
  return (
    <>
      <PublicHeader name={name} signedIn={signedIn} />
      <main className="fyn-wrap py-16 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
          <section className="fyn-enter-1 min-w-0 lg:col-span-6">
            <div className="flex items-center gap-3">
              <span className="eyebrow">Partner dashboard</span>
              <Badge>Sandbox</Badge>
            </div>
            <h1 className="fyn-h1 mt-5 text-ink">
              Guaranteed-rate payments,
              <span className="block text-ink-muted">in one API call.</span>
            </h1>
            <p className="mt-6 max-w-lg text-[15px] leading-relaxed text-ink-muted">
              Customers and their checks, quotes with your markup, locks, signed webhooks and the
              embeddable Lock button, on the sandbox API.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href={signedIn ? "/overview" : "/sign-in"} className="fyn-pill-light">
                <span>{signedIn ? "Open the dashboard" : "Sign in with a sandbox key"}</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </Link>
              <Link href="/sign-in#signup" className="fyn-pill-dark">
                Create a sandbox account
              </Link>
              <a href={docsUrl} className="fyn-pill-dark">
                Read the docs
              </a>
            </div>
            <pre className="font-mono-ui mt-10 overflow-x-auto rounded-card border border-line bg-surface p-5 text-[12.5px] leading-relaxed text-ink-muted">
              <code>{SNIPPET}</code>
            </pre>
          </section>

          <div className="fyn-enter-2 min-w-0 lg:col-span-6">
            <LockSummary
              eyebrow="Your customer's lock · 30 days"
              status={<Badge tone="accent">Example</Badge>}
              headline="Customer receives, guaranteed"
              amount={<Money value={parseMoney("9180", "EURC")} />}
              rate="0.9180 EURC per USDC"
              fee={<Money value={parseMoney("30", "USDC")} display="code" />}
              deposit={<Money value={parseMoney("500", "USDC")} display="code" />}
              settles="30 days after the lock"
              counterparty={`${name} (testnet)`}
              extra={[
                {
                  label: "Your markup (25 bps)",
                  value: <Money value={parseMoney("25", "USDC")} display="code" />,
                },
              ]}
              note="Example figures, not a quote. The markup is paid by your customer on top of the fee, to your payout address, when the lock is created."
            />
          </div>
        </div>

        <section className="mt-20 border-t border-line pt-12 sm:mt-28">
          <span className="eyebrow">How it works</span>
          <ol className="mt-6 grid gap-4 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="fyn-card rounded-card p-6">
                <span className="font-mono-ui text-[12px] text-ink-dim">0{i + 1}</span>
                <h2 className="mt-2 text-[17px] font-medium text-ink">{s.title}</h2>
                <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">{s.body}</p>
              </li>
            ))}
          </ol>
        </section>
      </main>
      <AppFooter
        name={name}
        note="Sandbox on Arc testnet. Test USDC and EURC; no real funds."
        links={[
          { label: "Website", href: webUrl },
          { label: "Docs", href: docsUrl },
          { label: "Legal", href: `${webUrl}/legal` },
        ]}
      />
    </>
  );
}
