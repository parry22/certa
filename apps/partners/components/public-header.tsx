import Link from "next/link";
import { AppHeader } from "@certa/ui";
import { docs, WEB_URL } from "../lib/links";

/** The header of the public pages: docs links, and sign in or back to the dashboard. */
export function PublicHeader({ name, signedIn }: { name: string; signedIn: boolean }) {
  return (
    <AppHeader
      name={name}
      app="Partners"
      homeHref={WEB_URL}
      nav={
        <>
          <a href={docs("/quickstart")} className="transition-colors hover:text-ink">
            Quickstart
          </a>
          <a href={docs("/reference")} className="transition-colors hover:text-ink">
            API reference
          </a>
        </>
      }
      actions={
        <Link
          href={signedIn ? "/overview" : "/sign-in"}
          className="fyn-pill-light h-9 px-4 text-[13px]"
        >
          <span>{signedIn ? "Open dashboard" : "Sign in"}</span>
          <span className="fyn-chevron" aria-hidden="true">
            ›
          </span>
        </Link>
      }
    />
  );
}
