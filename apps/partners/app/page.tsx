import { productName } from "@certa/config";
import { parseMoney } from "@certa/money";
import { Button, Money, StatusBadge } from "@certa/ui";

// Phase 0 shell: proves the app builds, runs and uses the shared design system.
export default function Home() {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-10 px-4 py-16 sm:px-6">
      <header className="flex items-center justify-between">
        <span className="font-semibold tracking-tight">{productName()}</span>
        <span className="text-sm text-ink-muted">Partner dashboard</span>
      </header>
      <section className="flex flex-col gap-4">
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
          Add guaranteed-rate payments with one API call.
        </h1>
        <p className="max-w-xl text-lg text-ink-muted">
          Keys, webhooks, the Lock button and your revenue share.
        </p>
      </section>
      <section className="flex flex-col gap-3 rounded-control border border-line bg-surface p-6">
        <div className="flex items-center justify-between">
          <span className="text-sm text-ink-muted">Example lock · 30 days</span>
          <StatusBadge status="active" />
        </div>
        <p className="text-2xl font-semibold">
          You receive <Money value={parseMoney("9180", "EURC")} />, guaranteed
        </p>
        <p className="text-sm text-ink-muted">
          For <Money value={parseMoney("10000", "USDC")} display="code" /> · placeholder figures,
          not a quote
        </p>
        <div>
          <Button disabled>Coming soon</Button>
        </div>
      </section>
    </main>
  );
}
