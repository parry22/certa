import type { ReactNode } from "react";
import { productName } from "@certa/config";
import { AppFooter, AppHeader, Badge, Button } from "@certa/ui";
import { requireSession } from "../../lib/session";
import { NavLinks } from "./nav-links";

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const { actor } = await requireSession();
  const name = productName();
  return (
    <div className="flex min-h-dvh flex-col">
      <AppHeader
        name={name}
        app="Admin console"
        homeHref="/"
        nav={<NavLinks />}
        actions={
          <>
            <Badge tone="caution">Internal</Badge>
            <form action="/sign-out" method="post">
              <Button type="submit" variant="ghost" size="sm">
                Sign out
              </Button>
            </form>
          </>
        }
      />
      {/* The header hides its navigation under md; phones get this row instead. */}
      <nav aria-label="Sections" className="border-b border-line md:hidden">
        <div className="fyn-wrap flex h-11 items-center gap-6 overflow-x-auto text-[14px]">
          <NavLinks />
        </div>
      </nav>
      <main className="fyn-wrap flex-1 py-10 sm:py-14">{children}</main>
      <AppFooter
        name={name}
        note={
          <>
            Internal tool. Not for customers. Signed in as{" "}
            <span className="text-ink-muted">{actor}</span>.
          </>
        }
      />
    </div>
  );
}
