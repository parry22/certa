import type { Metadata } from "next";
import { PublicShell } from "../../components/app-shell";
import { COUNTRIES } from "../../lib/company";
import { SIGN_IN_REASONS, googleClient } from "../../lib/google";
import { nextFromQuery } from "../../lib/next-path";
import { SignInForms } from "./sign-in-forms";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const next = nextFromQuery(sp.next);
  const notice = typeof sp.reason === "string" ? SIGN_IN_REASONS[sp.reason] : undefined;
  // The button shows only when this server has a Google OAuth client to run the flow with.
  const google = googleClient() !== null;
  return (
    <PublicShell>
      <main className="fyn-wrap py-14 sm:py-20">
        <span className="eyebrow">Runway Lock</span>
        <h1 className="fyn-h2 mt-3 text-ink">Sign in to lock your runway</h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink-muted">
          {google
            ? "One click. The first time, your company and its wallet are set up for you, so you can get a quote straight away."
            : "Create an account or sign in with your API key."}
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
          <>
            <section className="fyn-card mt-10 flex max-w-md flex-col gap-5 rounded-card p-6 sm:p-8">
              {/* A plain link: the flow starts on this server, which redirects to Google. */}
              <a
                href={`/auth/google?next=${encodeURIComponent(next)}`}
                className="fyn-pill-light w-full justify-center"
              >
                <GoogleMark />
                <span>Continue with Google</span>
              </a>
              <p className="text-[13px] leading-relaxed text-ink-muted">
                No forms and no keys to keep. You can rename your company on Account later.
              </p>
            </section>
            <details className="group mt-8 max-w-4xl">
              <summary className="cursor-pointer list-none text-[14px] text-ink-muted transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
                <span className="inline-flex items-center gap-2">
                  <span
                    className="inline-block transition-transform group-open:rotate-90"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                  Developers: sign in with an API key
                </span>
              </summary>
              <SignInForms next={next} countries={COUNTRIES} />
            </details>
          </>
        ) : (
          <SignInForms next={next} countries={COUNTRIES} />
        )}
      </main>
    </PublicShell>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z"
      />
      <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8l4-3.1z" />
      <path
        fill="#EA4335"
        d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z"
      />
    </svg>
  );
}
