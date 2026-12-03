import { productName } from "@certa/config";

const ENDPOINTS = [
  {
    method: "POST",
    path: "/v1/quotes",
    summary: "Generate an EIP-712 signed forward FX quote with optional partner spread.",
    request: `curl -X POST https://api.certa.finance/v1/quotes \\
  -H "Authorization: Bearer ck_live_..." \\
  -H "Idempotency-Key: 9b2c1a04-4e11-4d89-9a41" \\
  -H "Content-Type: application/json" \\
  -d '{
    "pair": "USDC/EURC",
    "side": "SELL_BASE",
    "deliverMinor": "10000000000",
    "maturitySeconds": 2592000,
    "clientSpreadBps": 25
  }'`,
    response: `{
  "quoteId": "qt_01J9XK8M4Z2P",
  "rateScaled": "918000000000000000",
  "receiveMinor": "9180000000",
  "depositMinor": "500000000",
  "feeMinor": "30000000",
  "clientSpreadMinor": "25000000",
  "expiresAt": "2026-12-02T15:30:30Z",
  "signature": "0xddb3f2a8...486e0a1b"
}`,
  },
  {
    method: "POST",
    path: "/v1/locks",
    summary: "Execute a signed quote on-chain and isolate collateral in CollateralEscrow.",
    request: `{
  "quoteId": "qt_01J9XK8M4Z2P",
  "customerAddress": "0x73CD7afa66062A63419EbbDc116dB9bc981C9D0E",
  "signature": "0xddb3f2a8...486e0a1b"
}`,
    response: `{
  "lockId": "1",
  "status": "ACTIVE",
  "txHash": "0x6a559e92c8a25fa3c3553bae6858122ac66619aba727d72b4a781a6ad17a3923",
  "maturityAt": "2027-01-01T15:30:00Z"
}`,
  },
  {
    method: "GET",
    path: "/v1/locks/:id/settlement-preview",
    summary: "Read-only settlement preview at any hypothetical spot rate prior to maturity.",
    request: `GET /v1/locks/1/settlement-preview?spotScaled=910000000000000000`,
    response: `{
  "lockId": "1",
  "lockedReceiveMinor": "9180000000",
  "unhedgedAtSpotMinor": "9100000000",
  "hedgeProtectionMinor": "80000000",
  "varianceMinor": "0"
}`,
  },
  {
    method: "POST",
    path: "/v1/locks/:id/settle",
    summary: "Settle a matured lock and deliver the exact guaranteed EURC payout on Arc.",
    request: `{
  "lockId": "1"
}`,
    response: `{
  "lockId": "1",
  "status": "SETTLED",
  "lockedMinor": "9180000000",
  "paidMinor": "9180000000",
  "varianceMinor": "0",
  "txHash": "0xa62bc04aed10ad60ece1918a85ebba761b41fffe6ad7e1b1fb7e100e0d0f3458"
}`,
  },
];

export default function DocsHome() {
  const name = productName();
  const webUrl = process.env.NEXT_PUBLIC_CERTA_WEB_URL ?? "http://localhost:3000";

  return (
    <div className="min-h-dvh bg-[#0a0a0a] text-white">
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#0a0a0a]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-6">
          <div className="flex items-center gap-5">
            <a href={webUrl} className="font-mono text-sm font-medium tracking-[0.18em] uppercase">
              {name}
            </a>
            <span className="rounded-full border border-white/15 bg-[#131313] px-3 py-0.5 font-mono text-[11px] text-[#8c8c8c]">
              API v1
            </span>
          </div>
          <nav className="flex items-center gap-6 text-sm text-[#8c8c8c]">
            <a href="#concepts" className="hover:text-white">
              Concepts
            </a>
            <a href="#endpoints" className="hover:text-white">
              Endpoints
            </a>
            <a href="#spread" className="hover:text-white">
              Client Spread
            </a>
            <a href="#webhooks" className="hover:text-white">
              Webhooks
            </a>
            <a
              href={`${webUrl}/demo`}
              className="inline-flex h-8 items-center rounded-full bg-white px-4 text-xs font-medium text-[#0a0a0a] hover:bg-[#e8e8e8]"
            >
              Get API Keys ›
            </a>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-16">
        <section className="max-w-3xl">
          <p className="font-mono text-xs tracking-[0.16em] text-[#737373] uppercase">
            Developer Documentation
          </p>
          <h1 className="mt-4 text-4xl font-normal tracking-tight text-white sm:text-5xl">
            Programmatic forward FX
            <span className="block text-[#8c8c8c]">for stablecoin platforms</span>
          </h1>
          <p className="mt-5 text-[15px] leading-relaxed text-[#8c8c8c]">
            Quote, Lock, Preview, and Settle USDC/EURC rate locks with exact integer minor-unit
            strings (6 decimals), 18-decimal fixed-point rates, and idempotent REST endpoints.
          </p>
        </section>

        <section
          id="concepts"
          className="mt-12 grid gap-4 rounded-2xl border border-white/[0.09] bg-[#131313] p-6 sm:grid-cols-3"
        >
          <div>
            <p className="font-mono text-[11px] tracking-[0.12em] text-[#737373] uppercase">
              Base URL
            </p>
            <p className="mt-1.5 font-mono text-sm text-white">https://api.certa.finance/v1</p>
          </div>
          <div>
            <p className="font-mono text-[11px] tracking-[0.12em] text-[#737373] uppercase">
              Authentication
            </p>
            <p className="mt-1.5 font-mono text-sm text-white">Bearer ck_live_... + Idempotency</p>
          </div>
          <div>
            <p className="font-mono text-[11px] tracking-[0.12em] text-[#737373] uppercase">
              Precision
            </p>
            <p className="mt-1.5 font-mono text-sm text-white">6-dec integer strings (no floats)</p>
          </div>
        </section>

        <section id="endpoints" className="mt-16 space-y-6">
          <h2 className="text-2xl font-normal tracking-tight text-white">Core Endpoints</h2>
          {ENDPOINTS.map((ep) => (
            <article
              key={ep.path}
              className="overflow-hidden rounded-2xl border border-white/[0.09] bg-[#131313]"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-6 py-4">
                <div className="flex items-center gap-3">
                  <span className="rounded bg-white px-2 py-0.5 font-mono text-xs font-medium text-[#0a0a0a]">
                    {ep.method}
                  </span>
                  <code className="font-mono text-sm text-white">{ep.path}</code>
                </div>
                <p className="text-sm text-[#8c8c8c]">{ep.summary}</p>
              </div>
              <div className="grid gap-6 p-6 md:grid-cols-2">
                <div>
                  <p className="font-mono text-[11px] tracking-[0.12em] text-[#737373] uppercase">
                    Request
                  </p>
                  <pre className="mt-2 overflow-x-auto rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-4 font-mono text-xs leading-relaxed text-white/85">
                    {ep.request}
                  </pre>
                </div>
                <div>
                  <p className="font-mono text-[11px] tracking-[0.12em] text-[#737373] uppercase">
                    Response
                  </p>
                  <pre className="mt-2 overflow-x-auto rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-4 font-mono text-xs leading-relaxed text-white/85">
                    {ep.response}
                  </pre>
                </div>
              </div>
            </article>
          ))}
        </section>

        <section
          id="spread"
          className="mt-16 grid gap-6 md:grid-cols-2"
        >
          <div className="rounded-2xl border border-white/[0.09] bg-[#131313] p-7">
            <h2 className="text-xl font-medium text-white">Client Spread (0–5% Markup)</h2>
            <p className="mt-3 text-sm leading-relaxed text-[#8c8c8c]">
              Platforms pass <code className="font-mono text-white">clientSpreadBps</code> (0 to
              500) on quote requests. The partner markup is included in the quote breakdown and
              settled directly in USDC to your partner fee address when the lock is funded.
            </p>
          </div>
          <div id="webhooks" className="rounded-2xl border border-white/[0.09] bg-[#131313] p-7">
            <h2 className="text-xl font-medium text-white">Signed Lifecycle Webhooks</h2>
            <p className="mt-3 text-sm leading-relaxed text-[#8c8c8c]">
              Subscribe to <code className="font-mono text-white">lock.created</code>,{" "}
              <code className="font-mono text-white">lock.matured</code>,{" "}
              <code className="font-mono text-white">lock.settled</code>, and{" "}
              <code className="font-mono text-white">lock.exited</code>. Verify deliveries with{" "}
              <code className="font-mono text-white">X-Certa-Signature</code> (HMAC-SHA256).
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
