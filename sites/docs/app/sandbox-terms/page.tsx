import type { Metadata } from "next";
import { PRODUCT } from "../../lib/site";

export const metadata: Metadata = { title: "Sandbox terms" };

// Decision X11: a placeholder until the legal terms exist (Phase 11). It states facts only.
export default function SandboxTerms() {
  return (
    <article className="prose-docs max-w-3xl">
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Sandbox terms</h1>
      <p>
        The sandbox is the {PRODUCT} API&apos;s test environment, used with <code>sk_test_</code>{" "}
        keys. Its balances have no value, nothing in it moves real money, and locks made in it are
        not contracts.
      </p>
    </article>
  );
}
