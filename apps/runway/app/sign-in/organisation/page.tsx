import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PublicShell } from "../../../components/app-shell";
import { SubmitButton } from "../../../components/submit-button";
import { googleSession } from "../../../lib/certa";
import { COUNTRIES } from "../../../lib/company";
import { safeNext } from "../../../lib/next-path";
import { chooseOrganisation } from "./actions";
import { NewOrganisationForm } from "./forms";

export const metadata: Metadata = { title: "Choose an organisation" };
export const dynamic = "force-dynamic";

/** After Google sign-in: pick the organisation to lock for, or create the first one. */
export default async function ChooseOrganisationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const g = await googleSession();
  if (!g) redirect("/sign-in?reason=expired");
  const sp = await searchParams;
  const next = safeNext(typeof sp.next === "string" ? sp.next : null);
  const orgs = g.me.organisations;
  return (
    <PublicShell>
      <main className="fyn-wrap py-14 sm:py-20">
        <span className="eyebrow">Signed in as {g.me.email}</span>
        <h1 className="fyn-h2 mt-3 text-ink">
          {orgs.length === 0 ? "Set up your company" : "Choose an organisation"}
        </h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink-muted">
          {orgs.length === 0
            ? "Your company gets a sandbox organisation and wallet on Arc testnet. Its business checks pass on their own in seconds. Test tokens only."
            : "Runway Lock works in one organisation at a time. Sign out to switch."}
        </p>
        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          {orgs.length > 0 ? (
            <section className="fyn-card flex flex-col gap-4 rounded-card p-6 sm:p-8">
              <span className="eyebrow">Your organisations</span>
              <ul className="flex flex-col gap-3">
                {orgs.map((o) => (
                  <li key={o.id}>
                    <form
                      action={chooseOrganisation}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line p-3"
                    >
                      <input type="hidden" name="id" value={o.id} />
                      <input type="hidden" name="next" value={next} />
                      <span className="min-w-0 text-[14px] text-ink">
                        {o.name} <span className="text-ink-muted">· {o.role}</span>
                      </span>
                      <SubmitButton size="sm" pendingText="Opening…">
                        Open
                      </SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section className="fyn-card flex flex-col gap-5 rounded-card p-6 sm:p-8">
            <span className="eyebrow">
              {orgs.length === 0 ? "Your company" : "Another organisation"}
            </span>
            <NewOrganisationForm next={next} idempotencyKey={randomUUID()} countries={COUNTRIES} />
          </section>
        </div>
      </main>
    </PublicShell>
  );
}
