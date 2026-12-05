import type { Metadata } from "next";
import { SignupForm } from "../../components/signup-form";
import { PARTNERS_URL, SANDBOX_API_URL } from "../../lib/site";

export const metadata: Metadata = { title: "Get an API key" };

export default function Signup() {
  return (
    <article className="max-w-2xl">
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Get an API key</h1>
      <p className="mt-3 text-ink-muted">
        Continue with Google. Your organisation is created on the way in and you land on its API
        keys, where one click makes an <code>sk_test_</code> key with every scope.
      </p>
      <a
        href={`${PARTNERS_URL}/sign-in?next=%2Fkeys`}
        className="fyn-pill-light mt-6 inline-flex h-11 px-6 text-[14px]"
      >
        Continue with Google
      </a>
      <details className="mt-12 border-t border-line pt-6">
        <summary className="cursor-pointer text-[14px] text-ink-muted hover:text-ink">
          No Google account? Sign up with email instead
        </summary>
        <div className="mt-4">
          <SignupForm apiUrl={SANDBOX_API_URL} />
        </div>
      </details>
    </article>
  );
}
