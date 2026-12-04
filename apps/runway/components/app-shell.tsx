import type { ReactNode } from "react";
import { productName } from "@certa/config";
import { AppFooter, AppHeader } from "@certa/ui";
import { signOut } from "../app/actions";
import { configuredUrl } from "../lib/hosting";
import { NavLinks } from "./nav-links";

export const webUrl = () =>
  configuredUrl(
    "NEXT_PUBLIC_CERTA_WEB_URL",
    process.env.NEXT_PUBLIC_CERTA_WEB_URL,
    "http://localhost:3000",
  );

const FOOTER_NOTE = "Arc testnet only. Test USDC and EURC; no real funds.";

function footerLinks(web: string) {
  return [
    { label: "Website", href: web },
    { label: "Hedging", href: `${web}/crypto-companies` },
    { label: "Pricing", href: `${web}/pricing` },
    { label: "Legal", href: `${web}/legal` },
  ];
}

/** The signed-in frame: header with navigation and sign-out, a nav row on phones, footer. */
export function AppShell({ children }: { children: ReactNode }) {
  const name = productName();
  const web = webUrl();
  return (
    <>
      <AppHeader
        name={name}
        app="Runway Lock"
        homeHref="/locks"
        nav={<NavLinks />}
        actions={
          <form action={signOut}>
            <button
              type="submit"
              className="text-[13px] text-ink-muted transition-colors hover:text-ink"
            >
              Sign out
            </button>
          </form>
        }
      />
      <nav aria-label="Runway Lock" className="border-b border-line md:hidden">
        <div className="fyn-wrap flex flex-wrap gap-x-5">
          <NavLinks variant="bar" />
        </div>
      </nav>
      <main className="fyn-wrap min-w-0 py-10 sm:py-14">{children}</main>
      <AppFooter name={name} note={FOOTER_NOTE} links={footerLinks(web)} />
    </>
  );
}

/** The public frame (landing and sign-in). */
export function PublicShell({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  const name = productName();
  const web = webUrl();
  return (
    <>
      <AppHeader name={name} app="Runway Lock" homeHref={web} actions={actions} />
      {children}
      <AppFooter name={name} note={FOOTER_NOTE} links={footerLinks(web)} />
    </>
  );
}

/** Page title block used by every app page. */
export function PageHead({
  eyebrow,
  title,
  lead,
  aside,
}: {
  eyebrow: string;
  title: ReactNode;
  lead?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <span className="eyebrow">{eyebrow}</span>
        <h1 className="fyn-h2 mt-3 text-ink">{title}</h1>
        {lead ? (
          <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink-muted">{lead}</p>
        ) : null}
      </div>
      {aside ? <div className="shrink-0">{aside}</div> : null}
    </div>
  );
}
