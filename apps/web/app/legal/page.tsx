import type { Metadata } from "next";
import { productName } from "@certa/config";
import { ContractList } from "../../components/contract-list";
import { DraftMarker } from "../../components/draft-marker";
import { messages } from "../../lib/i18n";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";

export const metadata: Metadata = {
  title: "Legal & Compliance",
  description:
    "Terms of service, risk disclosures, segregated escrow custody architecture, and verified contracts.",
};

const sections = (name: string) => [
  {
    id: "terms",
    title: "Terms of Service",
    body: `Access to ${name} forward FX locking facilities is restricted to onboarded commercial entities and authorized platform partners following KYB verification. Each lock constitutes a binding settlement obligation defined by the EIP-712 signed quote recorded on-chain.`,
  },
  {
    id: "risk",
    title: "Risk Disclosure",
    body: "Forward locks fix your payout amount at execution. Favorable spot rate movements between creation and maturity do not increase the delivered payout. Counterparties are responsible for verifying destination addresses and maintaining required collateral.",
  },
  {
    id: "counterparty",
    title: "Segregated Escrow vs. Title-Transfer Custody",
    body: `Unlike off-chain desks that take collateral on a title-transfer basis, ${name} isolates customer deposits and matching pool reserves per lock inside non-custodial CollateralEscrow smart contracts on Arc. No operator role can withdraw customer collateral outside settlement rules.`,
  },
  {
    id: "privacy",
    title: "Privacy Policy",
    body: "We collect only the entity verification and operational telemetry required to satisfy KYB/AML obligations, maintain API uptime, and deliver lifecycle webhooks. Business records are encrypted at rest and never sold to third parties.",
  },
  {
    // A placeholder until counsel settles the licence (W11); the footer links here.
    id: "licence",
    title: messages().legal.licenceTitle,
    body: messages().legal.licenceBody,
  },
];

export default function LegalPage() {
  const name = productName();

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] pt-14 pb-12 text-white sm:pt-20 sm:pb-14">
        <div className="fyn-wrap max-w-4xl">
          <span className="font-mono-ui text-xs tracking-[0.16em] text-[#808080] uppercase">
            Governance &amp; Custody
          </span>
          <h1 className="fyn-h1 mt-4 text-white">
            Legal &amp; compliance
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
                <p className="mt-3 text-[15px] leading-relaxed text-[#8c8c8c]">{s.body}</p>
              </section>
            ))}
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
