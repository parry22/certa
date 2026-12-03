import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AppFooter, Badge } from "@certa/ui";
import { PublicHeader } from "../../../components/public-header";
import { SubmitButton } from "../../../components/submit-button";
import { googleSession } from "../../../lib/certa";
import { FACTS } from "../../../lib/facts";
import { safeNext } from "../../../lib/format";
import { docs } from "../../../lib/links";
import { chooseOrganisation } from "./actions";
import { NewOrganisationForm } from "./forms";

export const metadata: Metadata = { title: "Choose an organisation" };
export const dynamic = "force-dynamic";

/** After Google sign-in: pick the organisation to act in, or create the first one. */
export default async function ChooseOrganisation({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const g = await googleSession();
  if (!g) redirect("/sign-in?reason=expired");
  const next = safeNext((await searchParams).next);
  const orgs = g.me.organisations;
  const name = FACTS.name;
  return (
    <>
      <PublicHeader name={name} signedIn={false} />
      <main className="fyn-wrap py-12 sm:py-16">
        <span className="eyebrow">Signed in as {g.me.email}</span>
        <h1 className="fyn-h2 mt-3 text-ink">
          {orgs.length === 0 ? "Set up your organisation" : "Choose an organisation"}
        </h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink-muted">
          {orgs.length === 0
            ? "Your organisation holds your customers, locks, webhooks and API keys. It runs on the sandbox: Arc testnet and test tokens only."
            : "The dashboard works in one organisation at a time. Sign out to switch."}
        </p>
        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          {orgs.length > 0 ? (
            <section className="fyn-card rounded-card p-5 sm:p-6">
              <h2 className="text-[17px] font-medium text-ink">Your organisations</h2>
              <ul className="mt-4 flex flex-col gap-3">
                {orgs.map((o) => (
                  <li key={o.id}>
                    <form
                      action={chooseOrganisation}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line p-3"
                    >
                      <input type="hidden" name="id" value={o.id} />
                      <input type="hidden" name="next" value={next} />
                      <span className="min-w-0 text-[14px] text-ink">
                        {o.name} <Badge tone="neutral">{o.role}</Badge>
                      </span>
                      <SubmitButton size="sm" pending="Opening…">
                        Open
                      </SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section className="fyn-card rounded-card p-5 sm:p-6">
            <h2 className="text-[17px] font-medium text-ink">
              {orgs.length === 0 ? "Your company" : "Create another organisation"}
            </h2>
            <p className="mt-1 mb-5 text-[14px] text-ink-muted">
              You become its owner, and can create API keys for your servers.
            </p>
            <NewOrganisationForm next={next} idempotencyKey={randomUUID()} />
          </section>
        </div>
      </main>
      <AppFooter
        name={name}
        note="Sandbox: Arc testnet, test tokens only."
        links={[
          { label: "Docs", href: docs() },
          { label: "Sandbox terms", href: docs("/sandbox-terms") },
        ]}
      />
    </>
  );
}
