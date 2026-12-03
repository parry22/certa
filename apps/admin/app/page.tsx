import { productName } from "@certa/config";
import { AppFooter, AppHeader, Badge } from "@certa/ui";

// The admin API that exists today (README, "Admin API"); the console replaces it later.
const ROUTES = [
  {
    method: "GET",
    path: "/admin/reconciliation/unreviewed",
    body: "Reconciliation runs with mismatches that no one has reviewed yet.",
  },
  {
    method: "POST",
    path: "/admin/reconciliation/:id/review",
    body: "Marks a run reviewed and resolves its risk event, with an audit row. Never unpauses.",
  },
];

export default function Home() {
  const name = productName();
  return (
    <>
      <AppHeader name={name} app="Admin console" actions={<Badge tone="caution">Internal</Badge>} />
      <main className="fyn-wrap py-16 sm:py-24">
        <section className="fyn-enter-1 max-w-2xl">
          <div className="flex items-center gap-3">
            <span className="eyebrow">Operations</span>
            <Badge>In development</Badge>
          </div>
          <h1 className="fyn-h1 mt-5 text-ink">
            Risk, compliance
            <span className="block text-ink-muted">and operations.</span>
          </h1>
          <p className="mt-6 max-w-lg text-[15px] leading-relaxed text-ink-muted">
            Internal only. Until the console is built, reviews go through the admin API with a
            bearer token (<code className="font-mono-ui text-ink">ADMIN_API_TOKEN</code>). Unpausing
            is an on-chain ADMIN action.
          </p>
        </section>

        <section className="fyn-enter-2 mt-14 grid gap-4 md:grid-cols-2">
          {ROUTES.map((r) => (
            <div key={r.path} className="fyn-card rounded-card p-6">
              <div className="flex items-center gap-3">
                <Badge tone="accent">{r.method}</Badge>
                <code className="font-mono-ui truncate text-[13px] text-ink">{r.path}</code>
              </div>
              <p className="mt-3 text-[14px] leading-relaxed text-ink-muted">{r.body}</p>
            </div>
          ))}
        </section>
      </main>
      <AppFooter name={name} note="Internal tool. Not for customers." />
    </>
  );
}
