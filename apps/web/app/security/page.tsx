import type { Metadata } from "next";
import { productName } from "@certa/config";
import { ContractList } from "../../components/contract-list";
import { DraftMarker } from "../../components/draft-marker";
import { RiskLimits } from "../../components/risk-limits";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";
import { siteRiskLimits } from "../../lib/terms";

export const metadata: Metadata = {
  title: "Security",
  description:
    "Segregated escrow per lock, signed quotes, risk limits and verified contracts on Arc.",
};

/**
 * Structure only (W11): every block is a draft for counsel. The stated facts are the site's
 * existing copy (escrow per lock, no operator withdrawal, signed quotes, testnet only); the
 * placeholders hold no text until counsel writes it.
 */
const sections = (name: string) => [
  {
    id: "escrow",
    title: "Segregated Escrow",
    body: `${name} isolates customer deposits and matching pool reserves per lock inside non-custodial CollateralEscrow smart contracts on Arc. No operator role can withdraw customer collateral outside settlement rules.`,
  },
  {
    id: "quotes",
    title: "Signed Quotes and On-Chain Receipts",
    body: "Each lock constitutes a binding settlement obligation defined by the EIP-712 signed quote recorded on-chain. Every quote, creation, and settlement carries a verifiable on-chain receipt.",
  },
  {
    id: "network",
    title: "Network",
    body: "Running on Arc testnet (chain 5042002): test tokens only.",
  },
  { id: "audits", title: "Audits", body: null },
  { id: "disclosure", title: "Responsible Disclosure", body: null },
];

const PLACEHOLDER = "Placeholder: no text until counsel completes this section.";

export default function SecurityPage() {
  const name = productName();
  const limits = siteRiskLimits();

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] pt-14 pb-12 text-white sm:pt-20 sm:pb-14">
        <div className="fyn-wrap max-w-4xl">
          <span className="font-mono-ui text-xs tracking-[0.16em] text-[#808080] uppercase">
            Governance &amp; Custody
          </span>
          <h1 className="fyn-h1 mt-4 text-white">
            Security
            <span className="block text-[#8c8c8c]">Transparent on-chain safeguards</span>
          </h1>
          <div className="mt-6">
            <DraftMarker />
          </div>

          <div className="mt-12 space-y-5">
            {sections(name).map((s) => (
              <section key={s.id} id={s.id} className="fyn-card rounded-2xl p-7 sm:p-8">
                <DraftMarker />
                <h2 className="mt-4 text-xl font-medium text-white">{s.title}</h2>
                <p className="mt-3 text-[15px] leading-relaxed text-[#8c8c8c]">
                  {s.body ?? PLACEHOLDER}
                </p>
              </section>
            ))}

            <section id="limits" className="fyn-card rounded-2xl p-7 sm:p-8">
              <DraftMarker />
              <h2 className="mt-4 text-xl font-medium text-white">Risk Limits</h2>
              <p className="mt-3 mb-5 text-[15px] leading-relaxed text-[#8c8c8c]">
                The pool&apos;s approved limits, from the platform configuration.
              </p>
              <RiskLimits limits={limits} />
            </section>
          </div>

          <section className="mt-12">
            <h2 className="text-xl font-medium text-white">Verified Contracts on Arc</h2>
            <ContractList />
          </section>
        </div>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
