import type { Metadata } from "next";
import { PublicShell } from "../../components/app-shell";
import { COUNTRIES } from "../../lib/company";
import { SignInForms } from "./sign-in-forms";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" ? sp.next : "/locks";
  return (
    <PublicShell>
      <main className="fyn-wrap py-14 sm:py-20">
        <span className="eyebrow">Runway Lock · sandbox</span>
        <h1 className="fyn-h2 mt-3 text-ink">Sign in to lock your runway</h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink-muted">
          The app runs on the sandbox API with Arc testnet tokens. Paste a sandbox key, or create a
          sandbox account: you get a key, and your company is set up with a sandbox wallet.
        </p>
        <SignInForms next={next} countries={COUNTRIES} />
      </main>
    </PublicShell>
  );
}
