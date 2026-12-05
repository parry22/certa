import type { Metadata } from "next";
import Link from "next/link";
import { AppFooter } from "@certa/ui";
import { PublicHeader } from "../../components/public-header";
import { session, signedInAs } from "../../lib/certa";
import { FACTS } from "../../lib/facts";
import { safeNext } from "../../lib/format";
import { SIGN_IN_REASONS, googleClient } from "../../lib/google";
import { docs } from "../../lib/links";
import { KeyForm, SignUpForm } from "./forms";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignIn({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; reason?: string }>;
}) {
  const { next, reason } = await searchParams;
  const s = await session();
  const name = FACTS.name;
  // The button shows only when this server has a Google OAuth client to run the flow with.
  const google = googleClient() !== null;
  const notice = reason ? SIGN_IN_REASONS[reason] : undefined;
  return (
    <>
      <PublicHeader name={name} signedIn={s !== null} />
      <main className="fyn-wrap py-12 sm:py-16">
        <span className="eyebrow">Partner dashboard</span>
        <h1 className="fyn-h2 mt-3 text-ink">
          {google ? "Sign in to the dashboard" : "Sign in with an API key"}
        </h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink-muted">
          {google
            ? "One click. The first time, your organisation is created for you and you land on API keys, ready to make your first call."
            : `Use your organisation's ${name} API key. It stays on this server and is never sent back to your browser.`}
        </p>
        {notice ? (
          <p
            role="status"
            className="mt-6 max-w-2xl rounded-card border border-caution/30 bg-caution/10 p-4 text-[14px] text-ink"
          >
            {notice}
          </p>
        ) : null}
        {s ? (
          <p className="mt-6 text-[14px] text-ink-muted">
            Signed in as <code className="font-mono-ui text-ink">{signedInAs(s)}</code>.{" "}
            <Link href="/overview" className="text-ink underline underline-offset-2">
              Open the dashboard
            </Link>{" "}
            or sign in another way below.
          </p>
        ) : null}
        {google ? (
          <section className="fyn-card mt-10 flex max-w-md flex-col gap-5 rounded-card p-6 sm:p-8">
            {/* A plain link: the flow starts on this server, which redirects to Google. */}
            <a
              href={`/auth/google?next=${encodeURIComponent(next ? safeNext(next) : "/keys")}`}
              className="fyn-pill-light w-full justify-center"
            >
              <span>Continue with Google</span>
              <span className="fyn-chevron" aria-hidden="true">
                ›
              </span>
            </a>
            <p className="text-[13px] leading-relaxed text-ink-muted">
              No forms. Rename your organisation and invite your team later.
            </p>
          </section>
        ) : null}
        {google ? (
          <details className="group mt-8 max-w-4xl">
            <summary className="cursor-pointer list-none text-[14px] text-ink-muted transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
              <span className="inline-flex items-center gap-2">
                <span
                  className="inline-block transition-transform group-open:rotate-90"
                  aria-hidden="true"
                >
                  ›
                </span>
                Already have a key? Sign in with it
              </span>
            </summary>
            <KeyAndSignUp next={safeNext(next)} />
          </details>
        ) : (
          <KeyAndSignUp next={safeNext(next)} />
        )}
      </main>
      <AppFooter
        name={name}
        note="FX locks in USDC and EURC, settled on Arc."
        links={[
          { label: "Docs", href: docs() },
          { label: "Terms", href: docs("/sandbox-terms") },
        ]}
      />
    </>
  );
}

function KeyAndSignUp({ next }: { next: string }) {
  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-2">
      <section className="fyn-card rounded-card p-5 sm:p-6">
        <h2 className="text-[17px] font-medium text-ink">I have a key</h2>
        <p className="mt-1 mb-5 text-[14px] text-ink-muted">Paste your API key.</p>
        <KeyForm next={next} />
      </section>
      <section id="signup" className="fyn-card rounded-card p-5 sm:p-6">
        <h2 className="text-[17px] font-medium text-ink">Create an account with email</h2>
        <p className="mt-1 mb-5 text-[14px] text-ink-muted">
          A new organisation and its first key, on screen once.
        </p>
        <SignUpForm />
      </section>
    </div>
  );
}
