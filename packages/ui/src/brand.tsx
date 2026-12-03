import type { ReactNode } from "react";
import { cn } from "./cn.js";

/** The product mark: an E-like frame closing on a point. Inherits the text colour. */
export function BrandMark({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 5.5H18.5M5 5.5V18.5M5 12H14.5M5 18.5H18.5"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="square"
      />
      <circle
        cx="18.5"
        cy="12"
        r="1.75"
        fill="currentColor"
        className="transition-transform duration-200 ease-out group-hover:scale-125 motion-reduce:transition-none"
        style={{ transformBox: "fill-box", transformOrigin: "center" }}
      />
    </svg>
  );
}

/** The product name as the site sets it: mono, uppercase, wide tracking, after the mark. */
export function Wordmark({
  name,
  href,
  className,
}: {
  name: string;
  href?: string;
  className?: string;
}) {
  const body = (
    <>
      <BrandMark className="h-5 w-5" />
      <span className="font-mono-ui text-sm font-medium tracking-[0.18em] uppercase">{name}</span>
    </>
  );
  const cls = cn(
    "group inline-flex items-center gap-2.5 text-ink transition-opacity duration-200 hover:opacity-90",
    className,
  );
  return href ? (
    <a href={href} className={cls} aria-label={`${name} home`}>
      {body}
    </a>
  ) : (
    <span className={cls}>{body}</span>
  );
}

/**
 * The sticky bar every app shares with the site: wordmark, the app's name after a hairline,
 * optional navigation, and actions on the right.
 */
export function AppHeader({
  name,
  app,
  homeHref,
  nav,
  actions,
}: {
  name: string;
  /** This app's name, e.g. "Runway Lock". */
  app: string;
  homeHref?: string;
  nav?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-50 border-b border-line bg-paper/90 backdrop-blur-md">
      <div className="fyn-wrap flex h-16 items-center justify-between gap-6">
        <div className="flex min-w-0 items-center gap-4">
          <Wordmark name={name} {...(homeHref ? { href: homeHref } : {})} />
          <span aria-hidden="true" className="hidden h-4 w-px bg-line-strong sm:block" />
          <span className="hidden truncate text-[14px] text-ink-muted sm:inline">{app}</span>
        </div>
        {nav ? (
          <nav
            aria-label={app}
            className="hidden items-center gap-7 text-[14px] text-ink-muted md:flex"
          >
            {nav}
          </nav>
        ) : null}
        {actions ? <div className="flex items-center gap-3">{actions}</div> : <span />}
      </div>
    </header>
  );
}

/** The quiet footer every app shares: name, a status line, links back to the site and docs. */
export function AppFooter({
  name,
  note,
  links = [],
}: {
  name: string;
  note?: ReactNode;
  links?: Array<{ label: string; href: string }>;
}) {
  return (
    <footer className="border-t border-line py-10">
      <div className="fyn-wrap flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-2">
          <Wordmark name={name} />
          {note ? <p className="text-[12px] text-ink-dim">{note}</p> : null}
        </div>
        {links.length > 0 ? (
          <ul className="flex flex-wrap gap-x-6 gap-y-2 text-[14px] text-ink-muted">
            {links.map((l) => (
              <li key={l.href}>
                <a href={l.href} className="transition-colors duration-150 hover:text-ink">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </footer>
  );
}
