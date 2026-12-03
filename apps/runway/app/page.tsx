import { productName } from "@certa/config";
import { parseMoney } from "@certa/money";
import { AppFooter, AppHeader, Badge, LockSummary, Money } from "@certa/ui";

const PLANNED = [
  {
    title: "Exposure map",
    body: "What you hold in USDC, what you owe in euros, and when each payment falls due.",
  },
  {
    title: "Lock a whole schedule",
    body: "Twelve payroll months or a loan's repayments, one lock per date, in one step.",
  },
  {
    title: "Adjust as plans change",
    body: "Cancel early at a quoted price today; partial close and roll forward come later.",
  },
];

export default function Home() {
  const name = productName();
  const webUrl = process.env.NEXT_PUBLIC_CERTA_WEB_URL ?? "http://localhost:3000";
  return (
    <>
      <AppHeader
        name={name}
        app="Runway Lock"
        homeHref={webUrl}
        actions={
          <a href={`${webUrl}/demo`} className="fyn-pill-light h-9 px-4 text-[13px]">
            <span>Join the waitlist</span>
            <span className="fyn-chevron" aria-hidden="true">
              ›
            </span>
          </a>
        }
      />
      <main className="fyn-wrap py-16 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
          <section className="fyn-enter-1 lg:col-span-6">
            <div className="flex items-center gap-3">
              <span className="eyebrow">Runway Lock</span>
              <Badge>In development</Badge>
            </div>
            <h1 className="fyn-h1 mt-5 text-ink">
              Your runway,
              <span className="block text-ink-muted">in the currency you spend.</span>
            </h1>
            <p className="mt-6 max-w-lg text-[15px] leading-relaxed text-ink-muted">
              Lock next quarter&apos;s euro payroll and vendor costs against your USDC treasury. The
              app opens soon; join the waitlist and we will set you up on testnet first.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a href={`${webUrl}/demo`} className="fyn-pill-light">
                <span>Join the waitlist</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </a>
              <a href={`${webUrl}/pricing`} className="fyn-pill-dark">
                See pricing
              </a>
            </div>
          </section>

          <div className="fyn-enter-2 lg:col-span-6">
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
          <span className="eyebrow">Planned</span>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {PLANNED.map((p) => (
              <div key={p.title} className="fyn-card rounded-card p-6">
                <h2 className="text-[17px] font-medium text-ink">{p.title}</h2>
                <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">{p.body}</p>
              </div>
            ))}
          </div>
        </section>
      </main>
      <AppFooter
        name={name}
        note="Arc testnet only. Test USDC and EURC; no real funds."
        links={[
          { label: "Website", href: webUrl },
          { label: "Pricing", href: `${webUrl}/pricing` },
          { label: "Legal", href: `${webUrl}/legal` },
        ]}
      />
    </>
  );
}
