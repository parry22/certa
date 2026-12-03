import { CONTRACTS, addressUrl, short } from "../lib/contracts";

const CONTRACT_LIST = Object.entries(CONTRACTS);

/** The deployed contracts on Arc, each linked to the explorer (/legal, /security). */
export function ContractList() {
  return (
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
  );
}
