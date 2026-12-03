import type { ReactNode } from "react";
import { AppFooter, AppHeader, Badge } from "@certa/ui";
import { DashNav } from "../../components/dash-nav";
import { requireSession, sessionMode, signedInAs } from "../../lib/certa";
import { FACTS } from "../../lib/facts";
import { docs, WEB_URL } from "../../lib/links";
import { signOut } from "../session-actions";

// Every page here reads the session cookies and calls the API: never prerendered.
export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const s = await requireSession();
  const name = FACTS.name;
  return (
    <>
      <AppHeader
        name={name}
        app="Partners"
        homeHref={WEB_URL}
        actions={
          <>
            <span className="hidden items-center gap-2 sm:flex">
              <Badge tone="caution">{sessionMode(s) === "test" ? "Sandbox" : "Live"}</Badge>
              <code className="font-mono-ui text-[12px] text-ink-muted">{signedInAs(s)}</code>
            </span>
            <form action={signOut}>
              <button
                type="submit"
                className="fyn-pill-dark h-9 px-4 text-[13px]"
                aria-label="Sign out"
              >
                Sign out
              </button>
            </form>
          </>
        }
      />
      <DashNav />
      <main className="fyn-wrap flex flex-col gap-8 py-10 sm:py-12">{children}</main>
      <AppFooter
        name={name}
        note="Sandbox on Arc testnet. Test USDC and EURC; no real funds."
        links={[
          { label: "Quickstart", href: docs("/quickstart") },
          { label: "API reference", href: docs("/reference") },
          { label: "Errors", href: docs("/errors") },
        ]}
      />
    </>
  );
}
