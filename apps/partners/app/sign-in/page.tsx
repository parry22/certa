import type { Metadata } from "next";
import Link from "next/link";
import { AppFooter } from "@certa/ui";
import { PublicHeader } from "../../components/public-header";
import { session } from "../../lib/certa";
import { FACTS } from "../../lib/facts";
import { safeNext } from "../../lib/format";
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
  return (
    <>
      <PublicHeader name={name} signedIn={s !== null} />
      <main className="fyn-wrap py-12 sm:py-16">
        <span className="eyebrow">Partner dashboard · sandbox</span>
        <h1 className="fyn-h2 mt-3 text-ink">Sign in with a sandbox key</h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink-muted">
          The dashboard works on the {name} sandbox API with your organisation&apos;s{" "}
          <code className="font-mono-ui text-ink">sk_test_</code> key. It stays on this server and
          is never sent back to your browser.
        </p>
        {reason === "expired" ? (
          <p
            role="status"
            className="mt-6 max-w-2xl rounded-card border border-caution/30 bg-caution/10 p-4 text-[14px] text-ink"
          >
            The API no longer accepts the key you signed in with. Sign in with a current key.
          </p>
        ) : null}
        {s ? (
          <p className="mt-6 text-[14px] text-ink-muted">
            Signed in with <code className="font-mono-ui text-ink">{s.key.prefix}…</code>.{" "}
            <Link href="/overview" className="text-ink underline underline-offset-2">
              Open the dashboard
            </Link>{" "}
            or sign in with another key below.
          </p>
        ) : null}
        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          <section className="fyn-card rounded-card p-5 sm:p-6">
            <h2 className="text-[17px] font-medium text-ink">I have a key</h2>
            <p className="mt-1 mb-5 text-[14px] text-ink-muted">Paste your sk_test_ key.</p>
            <KeyForm next={safeNext(next)} />
          </section>
          <section id="signup" className="fyn-card rounded-card p-5 sm:p-6">
            <h2 className="text-[17px] font-medium text-ink">Create a sandbox account</h2>
            <p className="mt-1 mb-5 text-[14px] text-ink-muted">
              A new sandbox organisation and its first key, on screen once.
            </p>
            <SignUpForm />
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
