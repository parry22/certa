import type { Metadata } from "next";
import { productName } from "@certa/config";
import { DemoForm } from "../../components/demo-form";
import { SiteFooter } from "../../components/site-footer";
import { SiteHeader } from "../../components/site-header";
import { isInterestKind } from "../../lib/links";

export const metadata: Metadata = {
  title: "Book a Demo",
  description:
    "Schedule onboarding, request API keys, or configure custom institutional lock limits.",
};

const STEPS = [
  { code: "01", title: "Onboard", text: "Streamlined KYB verification and on-chain allowlisting." },
  {
    code: "02",
    title: "Configure",
    text: "Choose dashboard access, Runway schedules, or API keys.",
  },
  { code: "03", title: "Lock", text: "Sign EIP-712 quotes and deposit 5–10% segregated escrow." },
  {
    code: "04",
    title: "Settle",
    text: "Receive exact EURC payouts 24/7 on testnet with zero settlement fees.",
  },
];

export default async function DemoPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const name = productName();
  const { kind } = await searchParams;

  return (
    <>
      <SiteHeader name={name} />
      <main className="bg-[#0a0a0a] pt-14 pb-12 text-white sm:pt-20 sm:pb-14">
        <div className="fyn-wrap grid gap-14 lg:grid-cols-12 lg:items-start">
          <div className="lg:col-span-5">
            <span className="font-mono-ui text-xs tracking-[0.16em] text-[#808080] uppercase">
              Onboarding
            </span>
            <h1 className="fyn-h1 mt-4 text-white">
              Lock your
              <span className="block text-[#8c8c8c]">first rate with {name}</span>
            </h1>
            <p className="mt-5 text-[15px] leading-relaxed text-[#8c8c8c]">
              Walk through your currency exposure, settlement calendar, and API setup with our team.
            </p>

            <div className="mt-10 space-y-5 border-t border-white/[0.08] pt-8">
              {STEPS.map((s) => (
                <div key={s.code} className="flex gap-4">
                  <span className="font-mono-ui text-xs text-[#808080]">{s.code}</span>
                  <div>
                    <p className="text-[15px] font-medium text-white">{s.title}</p>
                    <p className="text-[13px] text-[#8c8c8c]">{s.text}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7">
            <DemoForm key={String(kind)} kind={isInterestKind(kind) ? kind : "demo"} />
          </div>
        </div>
      </main>
      <SiteFooter name={name} />
    </>
  );
}
