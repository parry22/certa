import { productName } from "@certa/config";
import { EVENT_TYPES, EXAMPLES, curl, pretty } from "./examples";

const label = "font-mono text-[11px] tracking-[0.12em] text-[#737373] uppercase";
const pre =
  "mt-2 overflow-x-auto rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-4 font-mono text-xs leading-relaxed text-white/85";
const code = "font-mono text-white";

export default function DocsHome() {
  const name = productName();
  const webUrl = process.env.NEXT_PUBLIC_CERTA_WEB_URL ?? "http://localhost:3000";
  // The sandbox API (Arc testnet). Live keys and mainnet come later.
  const apiUrl = (process.env.NEXT_PUBLIC_CERTA_API_URL ?? "http://localhost:4000").replace(
    /\/+$/,
    "",
  );
  // The full developer docs (sites/docs): reference, guides, errors and sandbox sign-up.
  const docsUrl = (process.env.NEXT_PUBLIC_CERTA_DOCS_URL ?? "http://localhost:3010").replace(
    /\/+$/,
    "",
  );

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
            <a href="#endpoints" className="hover:text-white">
              Endpoints
            </a>
            <a href="#markup" className="hover:text-white">
              Partner markup
            </a>
            <a href="#webhooks" className="hover:text-white">
              Webhooks
            </a>
            <a href={`${docsUrl}/reference`} className="hover:text-white">
              Full reference
            </a>
            <a
              href={`${docsUrl}/signup`}
              className="inline-flex h-8 items-center rounded-full bg-white px-4 text-xs font-medium text-[#0a0a0a] hover:bg-[#e8e8e8]"
            >
              Get API keys ›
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
            Quote, lock, preview, cancel and settle USDC/EURC rate locks on Arc. Amounts are strings
            of integer minor units (6 decimals), rates are decimal strings of EURC per USDC, and
            every POST takes an <code className={code}>Idempotency-Key</code>. This page is a tour;
            the{" "}
            <a href={`${docsUrl}/reference`} className="text-white underline underline-offset-4">
              full API reference
            </a>
            ,{" "}
            <a href={`${docsUrl}/guides`} className="text-white underline underline-offset-4">
              guides
            </a>{" "}
            and{" "}
            <a href={`${docsUrl}/errors`} className="text-white underline underline-offset-4">
              error codes
            </a>{" "}
            are in the developer docs.
          </p>
        </section>

        <section
          id="concepts"
          className="mt-12 grid gap-4 rounded-2xl border border-white/[0.09] bg-[#131313] p-6 sm:grid-cols-3"
        >
          <div>
            <p className={label}>Base URL (sandbox, Arc testnet)</p>
            <p className="mt-1.5 font-mono text-sm break-all text-white">{apiUrl}/v1</p>
          </div>
          <div>
            <p className={label}>Authentication</p>
            <p className="mt-1.5 font-mono text-sm text-white">
              Bearer sk_test_… (sandbox) or sk_live_… (mainnet)
            </p>
          </div>
          <div>
            <p className={label}>Precision</p>
            <p className="mt-1.5 font-mono text-sm text-white">
              Integer minor-unit strings, never floats
            </p>
          </div>
        </section>

        <section id="endpoints" className="mt-16 space-y-6">
          <h2 className="text-2xl font-normal tracking-tight text-white">Core endpoints</h2>
          <p className="text-sm text-[#8c8c8c]">
            One sandbox lock, from customer to settlement. Long calldata and signatures are
            shortened here.
          </p>
          {EXAMPLES.map((ep) => (
            <article
              key={`${ep.method} ${ep.path}`}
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
                <div className="min-w-0">
                  <p className={label}>Request</p>
                  <pre className={pre}>{curl(ep, apiUrl)}</pre>
                </div>
                <div className="min-w-0">
                  <p className={label}>Response {ep.status}</p>
                  <pre className={`${pre} max-h-[28rem]`}>{pretty(ep.response)}</pre>
                  {ep.terms && (
                    <p className="mt-3 text-xs leading-relaxed text-[#8c8c8c]">{ep.terms}</p>
                  )}
                </div>
              </div>
            </article>
          ))}
          <p className="text-sm text-[#8c8c8c]">
            Lock statuses: <code className={code}>pending</code>,{" "}
            <code className={code}>active</code>, <code className={code}>settled</code>,{" "}
            <code className={code}>cancelled</code>, <code className={code}>defaulted</code> and{" "}
            <code className={code}>expired</code>. Every operation, with its errors, is in the{" "}
            <a href={`${docsUrl}/reference`} className="text-white underline underline-offset-4">
              API reference
            </a>
            .
          </p>
        </section>

        <section className="mt-16 grid gap-6 md:grid-cols-2">
          <div id="markup" className="rounded-2xl border border-white/[0.09] bg-[#131313] p-7">
            <h2 className="text-xl font-medium text-white">Partner markup (0–5%)</h2>
            <p className="mt-3 text-sm leading-relaxed text-[#8c8c8c]">
              Pass <code className={code}>markupBps</code> (0 to 500) on a quote; without it, your
              organisation&apos;s default applies. The amount is fixed on the quote as{" "}
              <code className={code}>partnerMarkup</code>, paid up front with the fee, and sent to
              you in the lock&apos;s own transaction. The locked <code className={code}>rate</code>,
              the <code className={code}>deposit</code> and the settlement amount do not change. A
              customer token cannot set it.
            </p>
          </div>
          <div id="webhooks" className="rounded-2xl border border-white/[0.09] bg-[#131313] p-7">
            <h2 className="text-xl font-medium text-white">Signed webhooks</h2>
            <p className="mt-3 text-sm leading-relaxed text-[#8c8c8c]">
              Subscribe to{" "}
              {EVENT_TYPES.map((t, i) => (
                <span key={t}>
                  <code className={code}>{t}</code>
                  {i < EVENT_TYPES.length - 2 ? ", " : i === EVENT_TYPES.length - 2 ? " and " : ""}
                </span>
              ))}
              . Each delivery carries <code className={code}>Certa-Signature: t=…,v1=…</code>, an
              HMAC-SHA256 of the timestamp and the raw body. See{" "}
              <a
                href={`${docsUrl}/guides/webhooks`}
                className="text-white underline underline-offset-4"
              >
                Handle webhooks safely
              </a>
              .
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
