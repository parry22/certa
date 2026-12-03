import type { Metadata } from "next";

export const metadata: Metadata = { title: "Sandbox: no legal terms yet" };

// Decision X11: a placeholder until the legal terms exist (Phase 11). It states facts only.
export default function SandboxTerms() {
  return (
    <article className="prose-docs max-w-3xl">
      <h1 className="text-4xl font-normal tracking-[-0.035em]">Sandbox: no legal terms yet</h1>
      <p>
        The sandbox runs on Arc testnet with test tokens that have no value. Nothing in it moves
        real money, and locks made in it are not contracts. Terms for live use will be published
        here before live keys are available.
      </p>
    </article>
  );
}
