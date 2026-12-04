import Link from "next/link";
import { redirect } from "next/navigation";
import { productName } from "@certa/config";
import { parseMoney } from "@certa/money";
import { Badge, LockSummary, Money } from "@certa/ui";
import { PublicShell, webUrl } from "../components/app-shell";
import { hasSession } from "../lib/certa";

const FEATURES = [
  {
    title: "Exposure map",
    body: "What your wallet holds, and every lock by maturity month: what you deliver and what you receive in each token, and the deposits held.",
  },
  {
    title: "Lock a whole schedule",
    body: "A quarterly payroll or a loan's repayments, one lock per date, each protected in its own contract.",
  },
  {
    title: "Weekend and intraday",
    body: "From one hour to 365 days, including Friday close to Monday open when FX desks are shut.",
  },
  {
    title: "Early exit",
    body: "Unwind an active lock before maturity at a signed mark-to-market price when dates shift.",
  },
];

export default async function Home() {
  if (await hasSession()) redirect("/locks");
  const name = productName();
  const web = webUrl();
  return (
    <PublicShell
      actions={
        <Link href="/sign-in" className="fyn-pill-light h-9 px-4 text-[13px]">
          <span>Sign in</span>
          <span className="fyn-chevron" aria-hidden="true">
            ›
          </span>
        </Link>
      }
    >
      <main className="fyn-wrap py-16 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
          <section className="fyn-enter-1 min-w-0 lg:col-span-6">
            <div className="flex items-center gap-3">
              <span className="eyebrow">Runway Lock</span>
              <Badge>Sandbox</Badge>
            </div>
            <h1 className="fyn-h1 mt-5 text-ink">
              Your runway,
              <span className="block text-ink-muted">in the currency you spend.</span>
            </h1>
            <p className="mt-6 max-w-lg text-[15px] leading-relaxed text-ink-muted">
              Lock next quarter&apos;s euro payroll and vendor costs against your USDC treasury, at
              a rate guaranteed on-chain. This app runs on Arc testnet with test tokens: sign in
              with a sandbox key, or create a sandbox account in a few seconds.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/sign-in" className="fyn-pill-light">
                <span>Create a sandbox account</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </Link>
              <a href={`${web}/pricing`} className="fyn-pill-dark">
                See pricing
              </a>
            </div>
          </section>

          <div className="fyn-enter-2 min-w-0 lg:col-span-6">
            <LockSummary
              eyebrow="Example lock · 30 days"
              status={<Badge tone="accent">Example</Badge>}
              headline="You receive, guaranteed"
              amount={<Money value={parseMoney("9180", "EURC")} />}
              rate="0.9180 EURC per USDC"
              fee={<Money value={parseMoney("30", "USDC")} display="code" />}
              deposit={<Money value={parseMoney("500", "USDC")} display="code" />}
              settles="30 days after you lock"
              counterparty={`${name} (testnet)`}
              extra={[
                {
                  label: "You deliver",
                  value: <Money value={parseMoney("10000", "USDC")} display="code" />,
                },
              ]}
              note="Example figures, not a quote: 0.30% fee and a 5% deposit, both paid in USDC when the lock is created. Live quotes come from the API."
            />
          </div>
        </div>

        <section className="mt-20 border-t border-line pt-12 sm:mt-28">
          <span className="eyebrow">What you can do</span>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map((p) => (
              <div key={p.title} className="fyn-card rounded-card p-6">
                <h2 className="text-[17px] font-medium text-ink">{p.title}</h2>
                <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">{p.body}</p>
              </div>
            ))}
          </div>
        </section>
      </main>
    </PublicShell>
  );
}
