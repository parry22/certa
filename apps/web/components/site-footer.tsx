import Link from "next/link";
import { CONTRACTS, addressUrl } from "../lib/contracts";
import { DEFAULT_LOCALE, messages } from "../lib/i18n";
import { LINKS, SIGNUP_URL } from "../lib/links";
import { LocaleSwitcher } from "./locale-switcher";
import { BrandMark } from "./site-header";
import { TrackedLink } from "./tracked-link";

type FooterLink = { href: string; label: string; newTab?: boolean };

function FooterColumn({ title, links }: { title: string; links: FooterLink[] }) {
  return (
    <div>
      <h3 className="text-[13px] font-medium text-[#808080]">{title}</h3>
      <ul className="mt-4 space-y-3 text-[14px] text-white/85">
        {links.map((l) => (
          <li key={`${l.href}-${l.label}`}>
            {l.href.startsWith("/") ? (
              <Link href={l.href} className="transition hover:text-white">
                {l.label}
              </Link>
            ) : (
              <a
                href={l.href}
                className="transition hover:text-white"
                {...(l.newTab ? { target: "_blank", rel: "noreferrer" } : {})}
              >
                {l.label}
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SiteFooter({ name }: { name: string }) {
  const t = messages();
  const f = t.footer;

  return (
    <footer className="border-t border-white/[0.08] bg-[#0a0a0a] py-12 sm:py-14 text-white">
      <div className="fyn-wrap">
        <div className="grid gap-14 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <Link href="/" className="inline-flex items-center gap-2.5">
              <BrandMark className="h-5 w-5" />
              <span className="font-mono-ui text-base font-medium tracking-[0.2em] uppercase">
                {name}
              </span>
            </Link>

            <p className="mt-5 max-w-sm text-[15px] leading-relaxed text-[#8c8c8c]">{f.tagline}</p>

            <div className="mt-6">
              <TrackedLink
                cta="footer_book_demo"
                href="/demo?kind=demo"
                className="fyn-link-underline"
              >
                <span>{t.cta.bookDemo}</span>
                <span className="fyn-arrow" aria-hidden="true">
                  ↗
                </span>
              </TrackedLink>
            </div>

            <p className="mt-10 max-w-md text-[12px] leading-relaxed text-[#808080]">
              © {new Date().getFullYear()} {name}. {f.notice}
            </p>
            <p className="font-mono-ui mt-3 text-[11px] tracking-[0.12em] text-[#808080] uppercase">
              {f.testnet}
            </p>
            <div className="mt-6">
              <LocaleSwitcher current={DEFAULT_LOCALE} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-10 sm:grid-cols-4 lg:col-span-8">
            <FooterColumn
              title={f.solutions}
              links={[
                { href: "/crypto-companies", label: t.nav.cryptoCompanies },
                { href: "/agencies", label: t.nav.agencies },
                { href: "/platforms", label: t.nav.platforms },
                { href: "/pool", label: t.nav.pool },
              ]}
            />
            <FooterColumn
              title={f.product}
              links={[
                { href: "/crypto-companies", label: f.currencyHedging },
                { href: "/pricing", label: f.indicativePricing },
                { href: "/platforms", label: f.treasuryPool },
                { href: LINKS.runway, label: f.runwayApp },
                { href: "/blog", label: f.blog },
              ]}
            />
            <FooterColumn
              title={f.platform}
              links={[
                { href: LINKS.docs, label: f.apiDocs },
                { href: SIGNUP_URL, label: t.cta.sandboxKey },
                { href: LINKS.partners, label: f.partnerPortal },
                { href: LINKS.pool, label: f.liquidityPool },
                { href: addressUrl(CONTRACTS.LockManager), label: f.contracts, newTab: true },
              ]}
            />
            <FooterColumn
              title={f.governance}
              links={[
                { href: "/legal", label: f.complianceOverview },
                { href: "/security", label: f.security },
                { href: "/legal#terms", label: f.terms },
                { href: "/legal#risk", label: f.risk },
                { href: "/legal#licence", label: f.licence },
                { href: "/demo?kind=demo", label: f.contact },
              ]}
            />
          </div>
        </div>
      </div>
    </footer>
  );
}
