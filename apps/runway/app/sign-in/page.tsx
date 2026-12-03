import type { Metadata } from "next";
import { PublicShell } from "../../components/app-shell";
import { COUNTRIES } from "../../lib/company";
import { SIGN_IN_REASONS, googleClient } from "../../lib/google";
import { safeNext } from "../../lib/next-path";
import { SignInForms } from "./sign-in-forms";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" ? sp.next : "/locks";
  const notice = typeof sp.reason === "string" ? SIGN_IN_REASONS[sp.reason] : undefined;
  // The button shows only when this server has a Google OAuth client to run the flow with.
  const google = googleClient() !== null;
  return (
    <PublicShell>
      <main className="fyn-wrap py-14 sm:py-20">
        <span className="eyebrow">Runway Lock · sandbox</span>
        <h1 className="fyn-h2 mt-3 text-ink">Sign in to lock your runway</h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink-muted">
          The app runs on the sandbox API with Arc testnet tokens.{" "}
          {google ? "Continue with Google, paste" : "Paste"} a sandbox key, or create a sandbox
          account: your company is set up with a sandbox wallet.
        </p>
        {notice ? (
          <p
            role="status"
            className="mt-6 max-w-2xl rounded-card border border-caution/30 bg-caution/10 p-4 text-[14px] text-ink"
          >
            {notice}
          </p>
        ) : null}
        {google ? (
          <section className="fyn-card mt-10 flex max-w-2xl flex-col gap-4 rounded-card p-6 sm:p-8">
            <div>
              <span className="eyebrow">Your account</span>
              <h2 className="mt-3 text-xl font-normal text-ink">Sign in with Google</h2>
              <p className="mt-2 text-[14px] text-ink-muted">
                No key to keep. The first time, you name your company and it is set up for you.
              </p>
            </div>
            {/* A plain link: the flow starts on this server, which redirects to Google. */}
            <div>
              <a
                href={`/auth/google?next=${encodeURIComponent(safeNext(next))}`}
                className="fyn-pill-light"
              >
                <span>Continue with Google</span>
                <span className="fyn-chevron" aria-hidden="true">
                  ›
                </span>
              </a>
            </div>
          </section>
        ) : null}
        <SignInForms next={next} countries={COUNTRIES} />
      </main>
    </PublicShell>
  );
}
