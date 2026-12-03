import type { Metadata } from "next";
import { productName } from "@certa/config";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";
import { CONTRACTS, addressUrl, short } from "../../lib/contracts";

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
];

const CONTRACT_LIST = Object.entries(CONTRACTS);

const DRAFT = "Draft — for counsel to complete";

function DraftMarker() {
  return (
    <p className="font-mono-ui inline-flex rounded-full border border-white/[0.16] px-3 py-1 text-[11px] tracking-[0.12em] text-white uppercase">
      {DRAFT}
    </p>
  );
}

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
            <div className="mt-4 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#131313]">
              <dl className="divide-y divide-white/[0.06] text-[14px]">
                {CONTRACT_LIST.map(([label, addr]) => (
                  <div key={label} className="flex items-center justify-between px-6 py-3.5">
                    <dt className="text-[#8c8c8c]">{label}</dt>
                    <dd>
                      <a
                        href={addressUrl(addr)}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono-ui text-white underline decoration-white/30 underline-offset-4 hover:decoration-white"
                      >
                        {short(addr, 10, 8)} ↗
                      </a>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        </div>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
