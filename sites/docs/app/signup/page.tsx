import type { Metadata } from "next";
import { SignupForm } from "../../components/signup-form";
import { SANDBOX_API_URL } from "../../lib/site";

export const metadata: Metadata = { title: "Get a sandbox key" };

export default function Signup() {
  return (
    <article className="max-w-2xl">
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Get a sandbox key</h1>
      <p className="mt-3 text-ink-muted">
        Creates a test organisation and an <code>sk_test_</code> key with every scope. The sandbox
        runs on Arc testnet with test tokens: nothing here moves real money. At most 5 sign-ups an
        hour from one address.
      </p>
      <SignupForm apiUrl={SANDBOX_API_URL} />
    </article>
  );
}
