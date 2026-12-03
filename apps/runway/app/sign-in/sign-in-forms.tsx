"use client";
import Link from "next/link";
import { useActionState } from "react";
import { Input } from "@certa/ui";
import { signInWithKey, signUpSandbox, type SignInState, type SignUpState } from "../actions";
import { CopyButton } from "../../components/copy-button";
import { ErrorNote } from "../../components/error-note";
import { SubmitButton } from "../../components/submit-button";
import { KybBadge } from "../../components/status";

const selectClass =
  "h-11 w-full rounded-lg border border-white/[0.12] bg-paper px-3 text-[14px] text-ink outline-none focus:border-white/40";

export function SignInForms({
  next,
  countries,
}: {
  next: string;
  countries: Array<[string, string]>;
}) {
  const [signIn, signInAction] = useActionState<SignInState, FormData>(signInWithKey, {});
  const [signUp, signUpAction] = useActionState<SignUpState, FormData>(signUpSandbox, {});

  if (signUp.apiKey) {
    return (
      <section className="fyn-card mt-10 max-w-2xl rounded-card p-6 sm:p-8">
        <span className="eyebrow">Your sandbox key</span>
        <p className="mt-4 text-[15px] text-ink">
          You are signed in. Copy the key now and keep it somewhere safe:{" "}
          <strong className="font-medium">it is shown once</strong> and cannot be shown again.
        </p>
        <div className="mt-5 flex flex-col gap-3 rounded-control border border-line-strong bg-paper p-4 sm:flex-row sm:items-center">
          <code className="font-mono-ui min-w-0 flex-1 text-[13px] break-all text-ink">
            {signUp.apiKey}
          </code>
          <CopyButton value={signUp.apiKey} label="Copy key" />
        </div>
        <p className="mt-3 text-[13px] text-caution">
          Anyone with this key can quote and lock for your sandbox organisation. The app keeps it in
          a secure cookie for 7 days; use it to sign in again after that.
        </p>
        {signUp.company ? (
          <p className="mt-5 flex flex-wrap items-center gap-2 text-[14px] text-ink-muted">
            Company <span className="text-ink">{signUp.company.name}</span> created; business
            checks:
            <KybBadge status={signUp.company.kybStatus} />
          </p>
        ) : null}
        {signUp.companyError ? <ErrorNote className="mt-5" error={signUp.companyError} /> : null}
        <div className="mt-7 flex flex-wrap gap-3">
          <Link href="/account" className="fyn-pill-light">
            <span>Continue to your account</span>
            <span className="fyn-chevron" aria-hidden="true">
              ›
            </span>
          </Link>
          {next !== "/locks" ? (
            <Link
              href={next.startsWith("/") && !next.startsWith("//") ? next : "/locks"}
              className="fyn-pill-dark"
            >
              Back to where you were
            </Link>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <div className="mt-10 grid gap-6 lg:grid-cols-2">
      <form action={signInAction} className="fyn-card flex flex-col gap-5 rounded-card p-6 sm:p-8">
        <div>
          <span className="eyebrow">I have a key</span>
          <h2 className="mt-3 text-xl font-normal text-ink">Paste a sandbox key</h2>
          <p className="mt-2 text-[14px] text-ink-muted">
            We check it with the API, then keep it in a secure cookie. It is never shown again.
          </p>
        </div>
        <input type="hidden" name="next" value={next} />
        <Input
          label="API key"
          name="key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="sk_test_…"
          required
        />
        {signIn.error ? <ErrorNote error={signIn.error} /> : null}
        <div>
          <SubmitButton pendingText="Checking the key…">Sign in</SubmitButton>
        </div>
      </form>

      <form action={signUpAction} className="fyn-card flex flex-col gap-5 rounded-card p-6 sm:p-8">
        <div>
          <span className="eyebrow">New here</span>
          <h2 className="mt-3 text-xl font-normal text-ink">Create a sandbox account</h2>
          <p className="mt-2 text-[14px] text-ink-muted">
            No business checks for you; your company&apos;s sandbox checks pass on their own in
            seconds. Test tokens only.
          </p>
        </div>
        <Input label="Work email" name="email" type="email" autoComplete="email" required />
        <Input
          label="Company name"
          name="company"
          autoComplete="organization"
          maxLength={100}
          required
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor="signup-country" className="eyebrow">
            Country
          </label>
          <select id="signup-country" name="country" defaultValue="DE" className={selectClass}>
            {countries.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {signUp.error ? <ErrorNote error={signUp.error} /> : null}
        <div>
          <SubmitButton pendingText="Creating your account…">Create account</SubmitButton>
        </div>
      </form>
    </div>
  );
}
