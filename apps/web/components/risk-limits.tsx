import { riskLimitRows } from "../lib/risk-limits";
import type { SiteRiskLimits } from "../lib/terms";

export function RiskLimits({ limits }: { limits: SiteRiskLimits }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.09] bg-[#131313]">
      <dl className="divide-y divide-white/[0.06] text-[14px]">
        {riskLimitRows(limits).map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-4 px-6 py-3.5">
            <dt className="text-[#8c8c8c]">{row.label}</dt>
            <dd className="font-mono-ui text-white">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
